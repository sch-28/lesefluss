import { Preferences } from "@capacitor/preferences";
import { log } from "../../utils/log";
import { activeDriver } from "../db";
import type { DbDriverKind } from "../db/driver";
import { readLongText } from "../db/long-text";
import { longText } from "../db/queries/books";
import { bookContent } from "../db/schema";
import { splitPassages } from "./passages";
import { onTextIndexSignals } from "./text-index-signals";
import {
	candidateOf,
	createFtsTable,
	dropBookRows,
	dropIndex,
	ftsTableExists,
	type IndexCounts,
	indexCounts,
	indexSizeBytes,
	markIndexed,
	PASSAGES_PER_TRANSACTION,
	probeFts,
	reconcilePlan,
	writePassageBatch,
} from "./text-index-store";

export type TextIndexCoverage = {
	/** False where this SQLite has no FTS5 (the legacy web store, a build without it). */
	available: boolean;
	enabled: boolean;
	building: boolean;
	counts: IndexCounts;
};

export type TextIndexStatus = TextIndexCoverage & { sizeBytes: number };

export type TextIndexDeps = {
	storageKind: () => DbDriverKind | null;
	readEnabled: () => Promise<boolean>;
	writeEnabled: (enabled: boolean) => Promise<void>;
	readText: (bookId: string) => Promise<string | null>;
	/** Between two batches, so reading and RSVP keep the thread. */
	pause: () => Promise<void>;
};

const ENABLED_KEY = "searchIndex.enabled";
const NOTIFY_MS = 1000;

/**
 * The book text index: keeps `book_text_fts` in step with the library in the
 * background, one book at a time. Content writes and deletes only nudge it
 * (`touchBookText`); `reconcile` compares every book with the index, so a
 * missed nudge, a crash or a sync pull is healed on the next start or pull.
 */
export class TextIndex {
	private available: boolean | null = null;
	private enabled = true;
	private enabledRead: Promise<void> | null = null;
	private started = false;
	private readonly pending = new Set<string>();
	private running: Promise<void> | null = null;
	private paused = false;
	private resume: (() => void) | null = null;
	private readonly listeners = new Set<() => void>();
	private notifyTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(private readonly deps: TextIndexDeps) {}

	/** Probes the store, makes the index match the switch, then reconciles. */
	async start(): Promise<void> {
		if (this.started) return;
		this.started = true;
		await this.readEnabled();
		const kind = this.deps.storageKind();
		// Every write on the legacy store rewrites the whole database, and its sql.js has no FTS5.
		this.available = kind !== null && kind !== "legacy" && (await probeFts());
		if (!this.available) {
			log("search", "book text index not available on this store");
			this.notify();
			return;
		}
		if (this.enabled) await this.ensureTable();
		else if (await ftsTableExists()) await dropIndex();
		await this.reconcile();
	}

	/** Queues books whose text changed or went away. */
	touch(bookIds: readonly string[]): void {
		if (!this.enabled || this.available === false) return;
		for (const id of bookIds) this.pending.add(id);
		this.kick();
	}

	/** Queues every stale book, most recently read first, and drops the rows of books gone. */
	async reconcile(): Promise<void> {
		if (!this.active()) return;
		const { stale, orphans } = await reconcilePlan();
		for (const id of orphans) await dropBookRows(id);
		for (const id of stale) this.pending.add(id);
		this.kick();
		this.notify();
	}

	/** Off removes the whole index; on rebuilds it in the background. */
	async setEnabled(enabled: boolean): Promise<void> {
		await this.readEnabled();
		if (enabled === this.enabled) return;
		this.enabled = enabled;
		await this.deps.writeEnabled(enabled);
		if (!enabled) {
			this.pending.clear();
			await this.running;
			if (this.available) await dropIndex();
		} else if (this.available) {
			await this.ensureTable();
			await this.reconcile();
		}
		this.notify();
	}

	/** Holds indexing between two batches while RSVP plays. */
	setPaused(paused: boolean): void {
		this.paused = paused;
		if (!paused) {
			this.resume?.();
			this.resume = null;
		}
	}

	/** Resolves once the queue is empty or indexing stopped. */
	async idle(): Promise<void> {
		while (this.running) await this.running;
	}

	/** Whether book text is searchable here and how much of the library is; without the size, which reads the whole index. */
	async coverage(): Promise<TextIndexCoverage> {
		await this.readEnabled();
		const available = this.available !== false && this.deps.storageKind() !== "legacy";
		return {
			available,
			enabled: this.enabled,
			building:
				available &&
				this.enabled &&
				(!this.started || this.running !== null || this.pending.size > 0),
			counts: await indexCounts(),
		};
	}

	async status(): Promise<TextIndexStatus> {
		const coverage = await this.coverage();
		const usable = coverage.available && coverage.enabled;
		return { ...coverage, sizeBytes: usable ? await indexSizeBytes() : 0 };
	}

	/** Called, at most once a second, while the index changes. */
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Read once, so the settings page is right before the index started. */
	private readEnabled(): Promise<void> {
		this.enabledRead ??= this.deps.readEnabled().then(
			(enabled) => {
				this.enabled = enabled;
			},
			(err) => log.warn("search", "book text index switch not read, kept on:", err),
		);
		return this.enabledRead;
	}

	private active(): boolean {
		return this.started && this.available === true && this.enabled;
	}

	private async ensureTable(): Promise<void> {
		// State rows without the table would claim books the index no longer holds.
		if (!(await ftsTableExists())) await dropIndex();
		await createFtsTable();
	}

	private kick(): void {
		if (this.running || !this.active() || this.pending.size === 0) return;
		this.running = this.drain().finally(() => {
			this.running = null;
			this.notify();
			this.kick();
		});
	}

	private async drain(): Promise<void> {
		while (this.active()) {
			const next = this.pending.values().next();
			if (next.done) return;
			this.pending.delete(next.value);
			try {
				await this.indexBook(next.value);
			} catch (err) {
				log.warn("search", `book ${next.value} not indexed, retried on the next start:`, err);
			}
			this.notify();
		}
	}

	private async indexBook(bookId: string): Promise<void> {
		const { sig } = await candidateOf(bookId);
		if (sig === null) {
			await dropBookRows(bookId);
			return;
		}
		const text = await this.deps.readText(bookId);
		if (!text) {
			await dropBookRows(bookId);
			return;
		}
		const passages = splitPassages(text);
		if (passages.length === 0) {
			await markIndexed(bookId, sig);
			return;
		}
		for (let i = 0; i < passages.length; i += PASSAGES_PER_TRANSACTION) {
			await this.waitWhilePaused();
			// Stopped mid-book: no state row is written, so the book stays stale.
			if (!this.active()) return;
			const last = i + PASSAGES_PER_TRANSACTION >= passages.length;
			await writePassageBatch(bookId, text, passages.slice(i, i + PASSAGES_PER_TRANSACTION), {
				first: i === 0,
				lastSig: last ? sig : null,
			});
			await this.deps.pause();
		}
	}

	private waitWhilePaused(): Promise<void> {
		if (!this.paused) return Promise.resolve();
		return new Promise((resolve) => {
			const previous = this.resume;
			this.resume = () => {
				previous?.();
				resolve();
			};
		});
	}

	private notify(): void {
		if (this.notifyTimer) return;
		this.notifyTimer = setTimeout(() => {
			this.notifyTimer = null;
			for (const listener of this.listeners) listener();
		}, NOTIFY_MS);
	}
}

function idlePause(): Promise<void> {
	return new Promise((resolve) => {
		if (typeof requestIdleCallback === "function")
			requestIdleCallback(() => resolve(), { timeout: 1000 });
		else setTimeout(resolve, 0);
	});
}

export const textIndex = new TextIndex({
	storageKind: () => activeDriver()?.kind ?? null,
	readEnabled: async () => (await Preferences.get({ key: ENABLED_KEY })).value !== "false",
	writeEnabled: (enabled) => Preferences.set({ key: ENABLED_KEY, value: String(enabled) }),
	readText: (bookId) =>
		readLongText(longText, bookContent, bookContent.content, bookContent.bookId, bookId),
	pause: idlePause,
});

onTextIndexSignals({
	touch: (bookIds) => textIndex.touch(bookIds),
	pause: (paused) => textIndex.setPaused(paused),
});

const START_DELAY_MS = 5000;
let startScheduled = false;

/** Call once the database is ready; indexing starts after the library's first render. */
export function startTextIndex(): void {
	if (startScheduled) return;
	startScheduled = true;
	setTimeout(() => {
		textIndex.start().catch((err) => log.warn("search", "book text index did not start:", err));
	}, START_DELAY_MS);
}
