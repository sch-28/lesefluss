import { randomBytes, timingSafeEqual } from "node:crypto";
import type { SocialIdentity } from "@lesefluss/core";
import { PAIR_MESSAGES_PER_SIDE, type PairScope, randomCodeText } from "@lesefluss/core/pairing";

export const PAIR_TTL_MS = 5 * 60_000;
export const PAIR_POLL_MS = 20_000;
// Joins to another account's code only; one's own devices are never counted.
export const PAIR_ANSWERS_PER_WINDOW = 30;
export const PAIR_LIMIT_WINDOW_MS = 10 * 60_000;
// A closed session keeps only why it closed, long enough for the other side's next poll.
const CLOSED_GRACE_MS = 60_000;

export type PairSide = "initiator" | "responder";
export type PairCloseReason = "done" | "cancelled" | "failed" | "expired";
/** Both accounts of an account pairing as the server knows them, for each side to bind. */
export type PairAdmission = { initiator: SocialIdentity; joiner: SocialIdentity };
export type PairItem =
	| { kind: "answer"; key: string; peer?: SocialIdentity; you?: SocialIdentity }
	| { kind: "message"; blob: string };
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
	scope: PairScope;
	initiatorUserId: string;
	responderUserId: string | null;
	initiatorToken: string;
	responderToken: string | null;
	expiresAt: number;
	/** Null once closed: from then on it holds no key, proof or ciphertext. */
	open: Open | null;
	closed: { reason: PairCloseReason; by: PairSide | null; at: number } | null;
	waiters: Set<() => void>;
};

/**
 * Relays a pairing between two devices of one user (scope `self`) or from one
 * account to another (scope `account`): public keys, proofs and ciphertext,
 * never a secret. Sessions live in memory only and are gone on a restart; a
 * table could replace this behind the same interface.
 *
 * A user holds at most one unanswered code per scope: a new one replaces the
 * older, so retrying never runs into a limit. A joined older code runs on, but
 * only one per scope, so no one can pile sessions up.
 *
 * The store knows nothing of friends: an account session is opened or
 * answered by another account only when the caller passes `admitted` after
 * its own checks, and only after charging the caller's join budget.
 */
export interface PairingStore {
	create(
		userId: string,
		commitment: string,
		scope?: PairScope,
	): { sid: string; token: string; expiresAt: number } | { error: PairError };
	/** The initiator of a live account session; null for any other sid, missing or not. */
	peekAccountInitiator(sid: string): { initiatorUserId: string } | null;
	/** Whether the caller started this live session; says nothing about anyone else's. */
	isOwnSession(userId: string, sid: string): boolean;
	/** Counts one join to another account's code against the caller's limit. */
	takeJoinBudget(userId: string): boolean;
	open(
		userId: string,
		sid: string,
		admitted?: boolean,
	): { commitment: string; expiresAt: number } | { error: PairError };
	/** `admitted` lets another account answer an account session, counted by takeJoinBudget. */
	answer(
		userId: string,
		sid: string,
		responderKey: string,
		admitted?: PairAdmission,
	): { token: string; expiresAt: number } | { error: PairError };
	/**
	 * An admitted account turns an account session down before answering it;
	 * the initiator's next poll reads it as cancelled by the peer.
	 */
	decline(userId: string, sid: string): { ok: true } | { error: PairError };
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
	/** The sid of each user's newest code per scope, so a new one finds the older without a scan. */
	const newest = new Map<string, string>();
	/** The one joined older code per user and scope a new code left running, so joins cannot pile up. */
	const runningOn = new Map<string, string>();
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
	const current = (sid: string): Session | null => {
		const session = sessions.get(sid);
		if (!session) return null;
		const t = now();
		if (!session.closed && t >= session.expiresAt) closeSession(session, "expired", null);
		if (session.closed && t >= session.closed.at + CLOSED_GRACE_MS) {
			sessions.delete(sid);
			return null;
		}
		return session;
	};

	/** The session only for an account taking part in it. */
	const live = (sid: string, userId: string): Session | null => {
		const session = current(sid);
		if (!session) return null;
		return session.initiatorUserId === userId || session.responderUserId === userId
			? session
			: null;
	};

	/** Whether this caller may join as the responder: an admitted other account, or the same one. */
	const mayJoin = (session: Session, userId: string, admitted: boolean): boolean =>
		session.scope === "account"
			? admitted && session.initiatorUserId !== userId
			: !admitted && session.initiatorUserId === userId;

	/** The side a token speaks for, held by the account on that side. */
	const participant = (session: Session, userId: string, token: string): PairSide | null => {
		if (session.initiatorUserId === userId && sameToken(token, session.initiatorToken))
			return "initiator";
		if (session.responderUserId === userId && sameToken(token, session.responderToken)) {
			return "responder";
		}
		return null;
	};

	const withinLimit = (userId: string): boolean => {
		const t = now();
		const recent = (answers.get(userId) ?? []).filter((at) => at > t - PAIR_LIMIT_WINDOW_MS);
		if (recent.length >= PAIR_ANSWERS_PER_WINDOW) {
			answers.set(userId, recent);
			return false;
		}
		recent.push(t);
		answers.set(userId, recent);
		return true;
	};

	return {
		create(userId, commitment, scope = "self") {
			const owner = `${scope}:${userId}`;
			const olderSid = newest.get(owner);
			const older = olderSid ? current(olderSid) : null;
			if (olderSid && older?.responderToken) {
				// A transfer under way between two other devices runs on, one at most.
				const earlier = current(runningOn.get(owner) ?? "");
				if (earlier && earlier !== older) closeSession(earlier, "cancelled", "initiator");
				runningOn.set(owner, olderSid);
			} else if (olderSid && older) {
				closeSession(older, "cancelled", "initiator");
				// Its waiting polls were just told and nobody joined it, so it need not linger.
				sessions.delete(olderSid);
			}
			let sid = randomCodeText(8);
			while (sessions.has(sid)) sid = randomCodeText(8);
			const session: Session = {
				sid,
				scope,
				initiatorUserId: userId,
				responderUserId: null,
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
			newest.set(owner, sid);
			return { sid, token: session.initiatorToken, expiresAt: session.expiresAt };
		},

		peekAccountInitiator(sid) {
			const session = current(sid);
			if (!session?.open || session.scope !== "account") return null;
			return { initiatorUserId: session.initiatorUserId };
		},

		isOwnSession: (userId, sid) => current(sid)?.initiatorUserId === userId,

		takeJoinBudget: (userId) => withinLimit(userId),

		open(userId, sid, admitted = false) {
			const session = current(sid);
			if (!session?.open || !mayJoin(session, userId, admitted)) return { error: "gone" };
			if (session.responderToken) return { error: "answered" };
			return { commitment: session.open.commitment, expiresAt: session.expiresAt };
		},

		answer(userId, sid, responderKey, admitted) {
			const session = current(sid);
			if (!session?.open || !mayJoin(session, userId, Boolean(admitted))) return { error: "gone" };
			if (session.responderToken) return { error: "answered" };
			const token = newToken();
			session.responderToken = token;
			session.responderUserId = userId;
			session.open.inbox.initiator.push(
				admitted
					? { kind: "answer", key: responderKey, peer: admitted.joiner, you: admitted.initiator }
					: { kind: "answer", key: responderKey },
			);
			wake(session);
			return { token, expiresAt: session.expiresAt };
		},

		decline(userId, sid) {
			const session = current(sid);
			if (!session?.open || !mayJoin(session, userId, true)) return { error: "gone" };
			if (session.responderToken) return { error: "answered" };
			closeSession(session, "cancelled", "responder");
			return { ok: true };
		},

		post(userId, sid, token, blob) {
			const session = live(sid, userId);
			if (!session) return { error: "gone" };
			const side = participant(session, userId, token);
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
			const side = participant(session, userId, token);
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
			const side = participant(session, userId, token);
			if (!side) return { error: "forbidden" };
			closeSession(session, reason, side);
			return { ok: true };
		},

		sweep() {
			for (const sid of [...sessions.keys()]) current(sid);
			for (const [owner, sid] of newest) if (!sessions.has(sid)) newest.delete(owner);
			for (const [owner, sid] of runningOn) if (!sessions.has(sid)) runningOn.delete(owner);
			const since = now() - PAIR_LIMIT_WINDOW_MS;
			for (const [userId, times] of answers) {
				if (times.every((at) => at <= since)) answers.delete(userId);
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
