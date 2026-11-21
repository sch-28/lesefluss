import type { LiveReport, LiveSnapshot } from "@lesefluss/core";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { buddyRead, socialProfile } from "~/db/schema";
import { loadState, toViewerRevision, visibleTo } from "./buddy-reads";
import { SocialError } from "./errors";
import { LiveBoard } from "./live-board";

const TICK_MS = 1000;
const SWEEP_MS = 5000;
const HEARTBEAT_MS = 15_000;

type Listener = {
	userId: string;
	send: (chunk: string) => void;
	close: () => void;
	/** Whether this viewer shares, and so sees, live activity. */
	isLive: boolean;
	visible: Set<string>;
	clientRev: number | undefined;
	/** Members read on their own revision; positions reach this viewer as words of theirs. */
	toViewer: (fromRev: number, position: number) => number;
};

const listeners = new Map<string, Set<Listener>>();

export const liveBoard = new LiveBoard(broadcast);

/**
 * The member's copy and who they may see. Throws not_found unless the buddy
 * read is in progress and they are a current member with a live book; any
 * other error is a failure to find out, not an answer.
 */
async function memberView(userId: string, buddyReadId: string, now: Date, clientRev?: number) {
	const [read] = await db.select().from(buddyRead).where(eq(buddyRead.id, buddyReadId));
	if (read?.status !== "in_progress") throw new SocialError("not_found");
	const state = await loadState(db, read, now);
	const member = state.current.find((m) => m.userId === userId);
	if (state.takenDown || !member?.book?.wordCount) throw new SocialError("not_found");
	return {
		wordCount: member.book.wordCount,
		contentRev: member.book.contentRev,
		visible: await visibleTo(db, userId, state.users, now),
		toViewer: await toViewerRevision(db, state, userId, clientRev),
	};
}

async function sharesLive(userId: string): Promise<boolean> {
	const [row] = await db
		.select({ on: socialProfile.shareLiveReading })
		.from(socialProfile)
		.where(eq(socialProfile.userId, userId));
	return row?.on ?? true;
}

/** Replaceable in tests, so the sweep can be driven without a database. */
export const liveChecks = { memberView, sharesLive };

function isNotMember(err: unknown): boolean {
	return err instanceof SocialError && err.code === "not_found";
}

export function snapshotFor(
	buddyReadId: string,
	viewer: Pick<Listener, "userId" | "isLive" | "visible" | "toViewer">,
): LiveSnapshot {
	return {
		buddyReadId,
		live: viewer.isLive,
		members: viewer.isLive
			? liveBoard
					.members(buddyReadId)
					.filter((m) => m.userId !== viewer.userId && viewer.visible.has(m.userId))
					.map(({ contentRev, ...m }) => ({
						...m,
						wordPosition: viewer.toViewer(contentRev, m.wordPosition),
					}))
			: [],
	};
}

function sse(event: string, data: unknown): string {
	return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function broadcast(buddyReadId: string): void {
	for (const l of listeners.get(buddyReadId) ?? []) {
		l.send(sse("snapshot", snapshotFor(buddyReadId, l)));
	}
}

let isSweeping = false;

/**
 * Readers who left the buddy read, were removed, lost the book or opted out
 * drop off; streams of viewers who are no longer members close; blocks and
 * opt-outs made since a stream opened take effect. A check that fails for any
 * other reason (a database hiccup) changes nothing and is retried next round.
 */
export async function sweep(now: Date): Promise<void> {
	if (isSweeping) return;
	isSweeping = true;
	try {
		for (const buddyReadId of liveBoard.readIds()) {
			for (const m of liveBoard.members(buddyReadId)) {
				try {
					await liveChecks.memberView(m.userId, buddyReadId, now);
					if (!(await liveChecks.sharesLive(m.userId))) liveBoard.stop(buddyReadId, m.userId);
				} catch (err) {
					if (isNotMember(err)) liveBoard.stop(buddyReadId, m.userId);
					else console.warn("live: reader check failed", err);
				}
			}
		}
		for (const [buddyReadId, set] of listeners) {
			for (const l of [...set]) {
				try {
					const { visible, toViewer } = await liveChecks.memberView(
						l.userId,
						buddyReadId,
						now,
						l.clientRev,
					);
					l.visible = visible;
					l.toViewer = toViewer;
					l.isLive = await liveChecks.sharesLive(l.userId);
				} catch (err) {
					if (isNotMember(err)) l.close();
					else console.warn("live: listener check failed", err);
				}
			}
			broadcast(buddyReadId);
		}
	} catch (err) {
		console.warn("live: sweep failed", err);
	} finally {
		isSweeping = false;
	}
}

let ticker: ReturnType<typeof setInterval> | null = null;
let lastSweep = 0;

function ensureTicker(): void {
	if (ticker) return;
	ticker = setInterval(() => {
		const now = Date.now();
		liveBoard.tick(now);
		if (now - lastSweep >= SWEEP_MS) {
			lastSweep = now;
			void sweep(new Date(now));
		}
	}, TICK_MS);
	ticker.unref?.();
}

/** A report from someone who opted out is dropped: they share nothing live. */
export async function reportLive(
	userId: string,
	buddyReadId: string,
	report: LiveReport,
	now = new Date(),
): Promise<void> {
	const { wordCount, contentRev } = await liveChecks.memberView(userId, buddyReadId, now);
	if (report.position > wordCount) throw new SocialError("invalid");
	if (!(await liveChecks.sharesLive(userId))) return;
	ensureTicker();
	liveBoard.report(buddyReadId, userId, report, { wordCount, contentRev }, now.getTime());
}

export function stopLive(userId: string, buddyReadId: string, sentAt?: number): void {
	liveBoard.stop(buddyReadId, userId, sentAt);
}

/** Opting out takes the user off every board at once; their open streams catch up on the next sweep. */
export function onShareLiveReadingOff(userId: string): void {
	liveBoard.stopEverywhere(userId);
}

/**
 * Server-sent events for one buddy read's live board: a `snapshot` on every
 * change, and a comment every 15 s so proxies keep the connection open.
 */
export async function openLiveStream(
	userId: string,
	buddyReadId: string,
	signal: AbortSignal,
	clientRev?: number,
): Promise<Response> {
	const { visible, toViewer } = await liveChecks.memberView(
		userId,
		buddyReadId,
		new Date(),
		clientRev,
	);
	const isLive = await liveChecks.sharesLive(userId);
	ensureTicker();
	const encoder = new TextEncoder();
	let cleanup = () => {};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let isOpen = true;
			const listener: Listener = {
				userId,
				isLive,
				visible,
				clientRev,
				toViewer,
				send: (chunk) => {
					if (!isOpen) return;
					try {
						controller.enqueue(encoder.encode(chunk));
					} catch {
						cleanup();
					}
				},
				close: () => cleanup(),
			};
			const set = listeners.get(buddyReadId) ?? new Set<Listener>();
			set.add(listener);
			listeners.set(buddyReadId, set);
			listener.send(sse("snapshot", snapshotFor(buddyReadId, listener)));
			const heartbeat = setInterval(() => listener.send(": ping\n\n"), HEARTBEAT_MS);
			cleanup = () => {
				if (!isOpen) return;
				isOpen = false;
				clearInterval(heartbeat);
				set.delete(listener);
				if (set.size === 0) listeners.delete(buddyReadId);
				try {
					controller.close();
				} catch {}
			};
			signal.addEventListener("abort", () => cleanup());
		},
		cancel() {
			cleanup();
		},
	});
	return new Response(stream, {
		headers: {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache, no-store",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no",
		},
	});
}
