import type { SocialIdentity } from "@lesefluss/core";
import type { ConnectorConfig } from "@lesefluss/core/connectors";
import { createPairEngine, PAIR_MESSAGES_PER_SIDE, type PairScope } from "@lesefluss/core/pairing";
import type { DesktopPairing } from "../../desktop";
import type { PairSession, PairState } from "../session";
import {
	PairServerError,
	type PairServerItem,
	type PairServerPoll,
	type PairTransport,
} from "../transport";

export const s3: Extract<ConnectorConfig, { kind: "s3" }> = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "auto",
	bucket: "books",
	prefix: "",
	pathStyle: true,
	accessKeyId: "AKIAEXAMPLEKEY",
	secretAccessKey: "very-secret-access-key",
	plainHttpConfirmed: false,
};
export const ID = "a1b2c3d4e5f60001";

type Side = "initiator" | "responder";
type Closed = { reason: "done" | "cancelled" | "failed" | "expired"; by: Side | null };

export const JAN: SocialIdentity = {
	userId: "user-jan",
	handle: "jan",
	name: "Jan",
	avatarUrl: null,
};
export const MIA: SocialIdentity = {
	userId: "user-mia",
	handle: "mia",
	name: "Mia",
	avatarUrl: null,
};

/**
 * The server's relay rules, in memory: inboxes, one responder, closing tells both.
 * `people`: who shows and who joins an account-scope code, as the relay names them.
 */
export function relay(
	people: { initiator: SocialIdentity; responder: SocialIdentity } | null = null,
) {
	const sessions = new Map<
		string,
		{
			key: string;
			scope: PairScope;
			tokens: Record<Side, string | null>;
			inbox: Record<Side, PairServerItem[]>;
			posted: Record<Side, number>;
			closed: Closed | null;
			wake: Set<() => void>;
		}
	>();
	let n = 0;
	const wake = (sid: string) => {
		const s = sessions.get(sid);
		for (const w of s?.wake ?? []) w();
		s?.wake.clear();
	};
	const sideOf = (sid: string, token: string): Side => {
		const s = sessions.get(sid);
		if (!s) throw new PairServerError("gone");
		if (s.tokens.initiator === token) return "initiator";
		if (s.tokens.responder === token) return "responder";
		throw new PairServerError("gone");
	};
	const transport: PairTransport = {
		async create(key, scope = "self") {
			const sid = `ABCDEFG${++n}`.slice(-8).replace(/[01IO]/g, "2");
			sessions.set(sid, {
				key,
				scope,
				tokens: { initiator: `token-initiator-${sid}-xxxx`, responder: null },
				inbox: { initiator: [], responder: [] },
				posted: { initiator: 0, responder: 0 },
				closed: null,
				wake: new Set(),
			});
			return { sid, token: `token-initiator-${sid}-xxxx`, expiresAt: 1_000_000 };
		},
		async open(sid) {
			const s = sessions.get(sid);
			if (!s || s.closed) throw new PairServerError("gone");
			if (s.tokens.responder) throw new PairServerError("answered");
			if (s.scope === "account") {
				return {
					commitment: s.key,
					expiresAt: 1_000_000,
					scope: "account",
					...(people ? { peer: people.initiator, you: people.responder } : {}),
				};
			}
			return { commitment: s.key, expiresAt: 1_000_000 };
		},
		async answer(sid, key) {
			const s = sessions.get(sid);
			if (!s || s.closed) throw new PairServerError("gone");
			if (s.tokens.responder) throw new PairServerError("answered");
			s.tokens.responder = `token-responder-${sid}-xxxx`;
			s.inbox.initiator.push(
				s.scope === "account" && people
					? { kind: "answer", key, peer: people.responder, you: people.initiator }
					: { kind: "answer", key },
			);
			wake(sid);
			return { token: s.tokens.responder, expiresAt: 1_000_000 };
		},
		async decline(sid) {
			const s = sessions.get(sid);
			if (!s || s.closed || s.scope !== "account") throw new PairServerError("gone");
			if (s.tokens.responder) throw new PairServerError("answered");
			s.closed = { reason: "cancelled", by: "responder" };
			wake(sid);
		},
		async send(sid, token, blob) {
			const side = sideOf(sid, token);
			const s = sessions.get(sid);
			if (!s || s.closed) throw new PairServerError("gone");
			if (++s.posted[side] > PAIR_MESSAGES_PER_SIDE) throw new PairServerError("limit");
			s.inbox[side === "initiator" ? "responder" : "initiator"].push({ kind: "message", blob });
			wake(sid);
		},
		async receive(sid, token, after, signal) {
			const side = sideOf(sid, token);
			const s = sessions.get(sid);
			if (!s) throw new PairServerError("gone");
			const answer = (): PairServerPoll | null => {
				if (s.closed)
					return {
						state: "closed",
						reason: s.closed.reason,
						byPeer: s.closed.by !== null && s.closed.by !== side,
					};
				const items = s.inbox[side].slice(after);
				return items.length ? { state: "open", items } : null;
			};
			const ready = answer();
			if (ready) return ready;
			await new Promise<void>((resolve) => {
				s.wake.add(resolve);
				signal.addEventListener("abort", () => resolve(), { once: true });
			});
			return answer() ?? { state: "open", items: [] };
		},
		async close(sid, token, reason) {
			const side = sideOf(sid, token);
			const s = sessions.get(sid);
			if (!s) return;
			s.closed ??= { reason, by: side };
			wake(sid);
		},
	};
	const expire = (sid: string) => {
		const s = sessions.get(sid);
		if (s) s.closed = { reason: "expired", by: null };
		wake(sid);
	};
	const restart = () => {
		const waiting = [...sessions.values()].flatMap((s) => [...s.wake]);
		sessions.clear();
		for (const w of waiting) w();
	};
	return { transport, sessions, expire, restart };
}

export function engineWith(
	held: Record<string, ConnectorConfig>,
	confirmSend?: () => Promise<boolean>,
) {
	const saved: Array<{ id: string; config: ConnectorConfig }> = [];
	const e = createPairEngine({
		loadConfig: async (id) => held[id] ?? null,
		saveConfig: async (id, config) => {
			saved.push({ id, config });
		},
		confirmSend,
	});
	const engine: DesktopPairing = {
		createInitiator: (i) => e.createInitiator(i),
		createResponder: (i) => e.createResponder(i),
		revealKey: (h, i) => e.revealKey(h, i),
		acceptReveal: (h, k) => e.acceptReveal(h, k),
		acceptProof: (h, p) => e.acceptProof(h, p),
		verifyInitiator: (h, p) => e.verifyInitiator(h, p),
		sealConfirm: (h) => e.sealConfirm(h),
		sealConnections: (h, i) => e.sealConnections(h, i),
		open: (h, b) => e.open(h, b),
		saveReceived: (h, id, i) => e.saveReceived(h, id, i),
		close: async (h) => e.close(h),
		testWith: (id, c) => e.testWith(id, c),
		checkOwnKey: (id, c) => e.checkOwnKey(id, c),
	};
	return { engine, saved };
}

export async function until(session: PairSession, step: PairState["step"]): Promise<PairState> {
	for (let i = 0; i < 200; i++) {
		if (session.current.step === step) return session.current;
		await new Promise((r) => setTimeout(r, 0));
	}
	throw new Error(`never reached ${step}, at ${JSON.stringify(session.current)}`);
}
