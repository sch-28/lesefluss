import type { QueryClient } from "@tanstack/react-query";
import { refreshAfterLeaving } from "../../pages/reader/leave-invalidation";
import { requestSyncPush, writeBookPosition } from "../../pages/reader/position-write";
import { nextPositionRevision, type PositionRow } from "../../services/db/queries/books";
import {
	clearPendingPosition,
	readPendingPosition,
	recoverPendingWord,
} from "../../services/pending-position";
import { countStaleSave } from "../../services/telemetry/position-counts";
import { publishPositionSave, tapReaderSeed } from "../../test-hooks/reader";
import { createGraceRegistry } from "../grace-registry";
import { createPositionController, type PositionController } from "../position/controller";
import { createSaveWriter, scheduleTimeout } from "../position/save-writer";
import { deferredWhileBusy } from "./device-deferral";
import { createExternalFollow } from "./external-follow";
import { listenerSet } from "./listener-set";
import { listenForPositionSignals } from "./position-signals";
import { trackStamps } from "./session-stamps";
import { type KindParts, openViewKind, type TextKind, type ViewKind } from "./view-kind";

/** The book row as the reader opens it. */
export type SessionBook = {
	id: string;
	seriesId: string | null;
	wordPosition: number;
	updatedAt: number;
	lastRead: number | null;
	contentRev: number;
};

export type ReaderSession<K extends ViewKind = TextKind> = KindParts<K> & {
	controller: PositionController;
	/** A row the book query brought; the reader decides whose position wins. */
	considerRow(row: PositionRow): void;
	followDevice(word: number, rev: number): void;
	/** Hears each landed save, e.g. the BLE push to a paired device; returns the unsubscribe. */
	onWritten(listener: (word: number) => void): () => void;
	setIsPlayingElsewhere(isPlaying: () => boolean): () => void;
};

export type SessionInput<K extends ViewKind = TextKind> = K & {
	book: SessionBook;
	queryClient: QueryClient;
	now?: () => number;
};

/**
 * Everything one open book needs, outside React: what its views read, the
 * controller and its writer. A double mount within the grace period gets the same session,
 * so a stale seed of the second mount is never applied.
 */
function openSession(input: SessionInput<ViewKind>) {
	const { book, queryClient, now = Date.now } = input;
	const { wordCount, parts, detectSkims, ...view } = openViewKind(input);
	const pending = readPendingPosition(book.id);
	const recovered = recoverPendingWord(
		book.wordPosition,
		book,
		book.contentRev,
		wordCount,
		pending,
	);
	clearPendingPosition(book.id);

	const written = listenerSet<number>();
	let follow: ReturnType<typeof deferredWhileBusy> | null = null;
	let isPlayingElsewhere: (() => boolean) | null = null;
	const isPlayingOther = () => isPlayingElsewhere?.() ?? false;
	let holds = 0;
	const stamps = trackStamps(book.id, (input) =>
		countStaleSave(writeBookPosition(queryClient, input)),
	);
	const writer = stamps.watch(
		createSaveWriter({
			bookId: book.id,
			seriesId: book.seriesId,
			contentRev: book.contentRev,
			baseRev: book.updatedAt,
			persistedWord: book.wordPosition,
			write: stamps.write,
			stampAt: nextPositionRevision,
			now,
			onWritten(word, source, over) {
				if (import.meta.env.DEV) publishPositionSave(book.id, word, source);
				follow?.written(word, source, over);
				written.emit(word);
				requestSyncPush();
			},
			onStale: (row) => follow?.consider(row, true),
		}),
	);
	const controller = createPositionController({
		word: recovered ?? book.wordPosition,
		wordCount,
		writer,
		now,
		detectSkims,
		schedule: scheduleTimeout,
	});
	const followNow = createExternalFollow({
		wordCount,
		seenRev: book.updatedAt,
		durableWord: book.wordPosition,
		controller,
		writer,
		isShown: () => holds > 0,
		stamps,
		isPlayingElsewhere: isPlayingOther,
		now,
	});
	follow = deferredWhileBusy(controller, followNow, isPlayingOther, stamps);
	if (recovered !== null && pending)
		writer.save(recovered, "recovered", { at: pending.at, stamp: pending.stamp });

	const stopSignals = listenForPositionSignals(book.id, follow, controller);

	const session: ReaderSession<ViewKind> & { hold(): () => void; dispose(): void } = {
		...parts,
		controller,
		considerRow(row) {
			const consider = (seed: typeof row) => follow?.consider(seed, true);
			if (import.meta.env.DEV && tapReaderSeed(book.id, row, controller, consider)) return;
			follow?.consider(row, true);
		},
		followDevice: (word, rev) => follow?.device(word, rev),
		onWritten: written.add,
		setIsPlayingElsewhere(next) {
			isPlayingElsewhere = next;
			follow?.recheck();
			return () => {
				if (isPlayingElsewhere === next) isPlayingElsewhere = null;
			};
		},
		hold() {
			holds++;
			let held = true;
			return () => {
				if (held) holds--;
				held = false;
			};
		},
		dispose() {
			stopSignals();
			void controller.dispose().finally(view.dispose);
			view.release();
		},
	};
	return session;
}

const sessions = createGraceRegistry<ReturnType<typeof openSession>>((session) =>
	session.dispose(),
);

export const sessionKey = (
	bookId: string,
	contentRev: number,
	textLength: number,
	markupLength: number,
) => `${bookId}:${contentRev}:${textLength}:${markupLength}`;

/**
 * The session for `key`, opened on first use. `leave` ends this hold: it saves
 * what the controller holds back, pushes it to sync and refreshes the library
 * once it landed; the session itself lives on through the grace period.
 */
export function acquireReaderSession<K extends ViewKind = TextKind>(
	key: string,
	input: SessionInput<K>,
): { session: ReaderSession<K>; leave: () => void } {
	const { value, release } = sessions.acquire(key, () => openSession(input));
	const unhold = value.hold();
	const openedAt = value.controller.word();
	return {
		session: value as unknown as ReaderSession<K>,
		leave() {
			unhold();
			const moved = value.controller.word() !== openedAt;
			const landed = value.controller.flush();
			if (moved) requestSyncPush(0);
			refreshAfterLeaving(input.queryClient, input.book.id, landed, { isSaving: moved });
			release();
		},
	};
}

export const peekReaderSession = <K extends ViewKind = TextKind>(key: string) =>
	sessions.peek(key) as ReaderSession<K> | undefined;
