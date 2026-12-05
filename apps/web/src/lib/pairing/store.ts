import { randomBytes, timingSafeEqual } from "node:crypto";
import { PAIR_MESSAGES_PER_SIDE, randomCodeText } from "@lesefluss/core/pairing";

export const PAIR_TTL_MS = 5 * 60_000;
export const PAIR_POLL_MS = 20_000;
export const PAIR_MAX_OPEN_PER_USER = 2;
export const PAIR_CREATES_PER_WINDOW = 5;
export const PAIR_ANSWERS_PER_WINDOW = 10;
export const PAIR_LIMIT_WINDOW_MS = 10 * 60_000;
// A closed session keeps only why it closed, long enough for the other side's next poll.
const CLOSED_GRACE_MS = 60_000;

export type PairSide = "initiator" | "responder";
export type PairCloseReason = "done" | "cancelled" | "failed" | "expired";
export type PairItem = { kind: "answer"; key: string } | { kind: "message"; blob: string };
export type PairPoll =
	| { state: "open"; items: PairItem[] }
	| { state: "closed"; reason: PairCloseReason; byPeer: boolean };
export type PairError = "gone" | "answered" | "forbidden" | "limit" | "full";

type Open = {
	/** The initiator's key stays hidden until the responder's is fixed. */
	commitment: string;
	inbox: Record<PairSide, PairItem[]>;
	posted: Record<PairSide, number>;
};

type Session = {
	sid: string;
	userId: string;
	initiatorToken: string;
	responderToken: string | null;
	expiresAt: number;
	/** Null once closed: from then on it holds no key, proof or ciphertext. */
	open: Open | null;
	closed: { reason: PairCloseReason; by: PairSide | null; at: number } | null;
	waiters: Set<() => void>;
};

/**
 * Relays a pairing between two devices of one user: public keys, proofs and
 * ciphertext, never a secret. Sessions live in memory only and are gone on a
 * restart; a table could replace this behind the same interface.
 */
export interface PairingStore {
	create(
		userId: string,
		commitment: string,
	): { sid: string; token: string; expiresAt: number } | { error: PairError };
	open(
		userId: string,
		sid: string,
	): { commitment: string; expiresAt: number } | { error: PairError };
	answer(
		userId: string,
		sid: string,
		responderKey: string,
	): { token: string; expiresAt: number } | { error: PairError };
	post(
		userId: string,
		sid: string,
		token: string,
		blob: string,
	): { ok: true } | { error: PairError };
	poll(
		userId: string,
		sid: string,
		token: string,
		after: number,
		signal?: AbortSignal,
	): Promise<PairPoll | { error: PairError }>;
	close(
		userId: string,
		sid: string,
		token: string,
		reason: Exclude<PairCloseReason, "expired">,
	): { ok: true } | { error: PairError };
	sweep(): void;
	size(): number;
}

const newToken = () => randomBytes(32).toString("base64url");

function sameToken(a: string, b: string | null): boolean {
	if (b === null) return false;
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

export function createMemoryPairingStore(
	options: { now?: () => number; pollMs?: number } = {},
): PairingStore {
	const now = options.now ?? Date.now;
	const pollMs = options.pollMs ?? PAIR_POLL_MS;
	const sessions = new Map<string, Session>();
	const creates = new Map<string, number[]>();
	const answers = new Map<string, number[]>();

	const wake = (session: Session) => {
		for (const waiter of session.waiters) waiter();
		session.waiters.clear();
	};

	const closeSession = (session: Session, reason: PairCloseReason, by: PairSide | null) => {
		if (session.closed) return;
		session.open = null;
		session.closed = { reason, by, at: now() };
		wake(session);
	};

	/** The session as it stands now: expired ones close, long-closed ones are forgotten. */
	const live = (sid: string, userId: string): Session | null => {
		const session = sessions.get(sid);
		if (!session) return null;
		const t = now();
		if (!session.closed && t >= session.expiresAt) closeSession(session, "expired", null);
		if (session.closed && t >= session.closed.at + CLOSED_GRACE_MS) {
			sessions.delete(sid);
			return null;
		}
		return session.userId === userId ? session : null;
	};

	const participant = (session: Session, token: string): PairSide | null => {
		if (sameToken(token, session.initiatorToken)) return "initiator";
		if (sameToken(token, session.responderToken)) return "responder";
		return null;
	};

	const withinLimit = (counts: Map<string, number[]>, userId: string, max: number): boolean => {
		const t = now();
		const recent = (counts.get(userId) ?? []).filter((at) => at > t - PAIR_LIMIT_WINDOW_MS);
		if (recent.length >= max) {
			counts.set(userId, recent);
			return false;
		}
		recent.push(t);
		counts.set(userId, recent);
		return true;
	};

	return {
		create(userId, commitment) {
			let open = 0;
			for (const sid of [...sessions.keys()]) {
				const session = live(sid, userId);
				if (session && !session.closed) open++;
			}
			if (open >= PAIR_MAX_OPEN_PER_USER) return { error: "limit" };
			if (!withinLimit(creates, userId, PAIR_CREATES_PER_WINDOW)) return { error: "limit" };
			let sid = randomCodeText(8);
			while (sessions.has(sid)) sid = randomCodeText(8);
			const session: Session = {
				sid,
				userId,
				initiatorToken: newToken(),
				expiresAt: now() + PAIR_TTL_MS,
				responderToken: null,
				open: {
					commitment,
					inbox: { initiator: [], responder: [] },
					posted: { initiator: 0, responder: 0 },
				},
				closed: null,
				waiters: new Set(),
			};
			sessions.set(sid, session);
			return { sid, token: session.initiatorToken, expiresAt: session.expiresAt };
		},

		open(userId, sid) {
			const session = live(sid, userId);
			if (!session?.open) return { error: "gone" };
			if (session.responderToken) return { error: "answered" };
			return { commitment: session.open.commitment, expiresAt: session.expiresAt };
		},

		answer(userId, sid, responderKey) {
			if (!withinLimit(answers, userId, PAIR_ANSWERS_PER_WINDOW)) return { error: "limit" };
			const session = live(sid, userId);
			if (!session?.open) return { error: "gone" };
			if (session.responderToken) return { error: "answered" };
			const token = newToken();
			session.responderToken = token;
			session.open.inbox.initiator.push({ kind: "answer", key: responderKey });
			wake(session);
			return { token, expiresAt: session.expiresAt };
		},

		post(userId, sid, token, blob) {
			const session = live(sid, userId);
			if (!session) return { error: "gone" };
			const side = participant(session, token);
			if (!side) return { error: "forbidden" };
			if (!session.open || !session.responderToken) return { error: "gone" };
			if (session.open.posted[side] >= PAIR_MESSAGES_PER_SIDE) return { error: "full" };
			session.open.posted[side]++;
			session.open.inbox[side === "initiator" ? "responder" : "initiator"].push({
				kind: "message",
				blob,
			});
			wake(session);
			return { ok: true };
		},

		async poll(userId, sid, token, after, signal) {
			const session = live(sid, userId);
			if (!session) return { error: "gone" };
			const side = participant(session, token);
			if (!side) return { error: "forbidden" };
			const answer = (): PairPoll | null => {
				const current = live(sid, userId);
				if (!current?.open || current.closed) {
					const closed = current?.closed ?? session.closed;
					if (!closed) return { state: "closed", reason: "expired", byPeer: false };
					return {
						state: "closed",
						reason: closed.reason,
						byPeer: closed.by !== null && closed.by !== side,
					};
				}
				const items = current.open.inbox[side].slice(after);
				return items.length ? { state: "open", items } : null;
			};
			const ready = answer();
			if (ready) return ready;
			await new Promise<void>((resolve) => {
				const done = () => {
					clearTimeout(timer);
					signal?.removeEventListener("abort", done);
					session.waiters.delete(done);
					resolve();
				};
				const timer = setTimeout(done, Math.min(pollMs, Math.max(0, session.expiresAt - now())));
				session.waiters.add(done);
				signal?.addEventListener("abort", done, { once: true });
			});
			return answer() ?? { state: "open", items: [] };
		},

		close(userId, sid, token, reason) {
			const session = live(sid, userId);
			if (!session) return { error: "gone" };
			const side = participant(session, token);
			if (!side) return { error: "forbidden" };
			closeSession(session, reason, side);
			return { ok: true };
		},

		sweep() {
			for (const session of [...sessions.values()]) {
				live(session.sid, session.userId);
			}
			const since = now() - PAIR_LIMIT_WINDOW_MS;
			for (const counts of [creates, answers]) {
				for (const [userId, times] of counts) {
					if (times.every((at) => at <= since)) counts.delete(userId);
				}
			}
		},

		size: () => sessions.size,
	};
}

let store: PairingStore | null = null;
let sweeper: ReturnType<typeof setInterval> | null = null;
const SWEEP_INTERVAL_MS = 30_000;

/** One store per server process, swept so an abandoned session never outlives its TTL by much. */
export function getPairingStore(): PairingStore {
	if (!store) {
		store = createMemoryPairingStore();
		const current = store;
		sweeper = setInterval(() => current.sweep(), SWEEP_INTERVAL_MS);
		sweeper.unref?.();
	}
	return store;
}
