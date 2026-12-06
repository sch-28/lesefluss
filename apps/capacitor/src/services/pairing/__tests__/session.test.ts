import type { ConnectorConfig } from "@lesefluss/core/connectors";
import {
	createPairEngine,
	PAIR_MESSAGES_PER_SIDE,
	type PairCode,
	parsePairLink,
} from "@lesefluss/core/pairing";
import { describe, expect, it } from "vitest";
import type { DesktopPairing } from "../../desktop";
import { PairSession, type PairState } from "../session";
import {
	PairServerError,
	type PairServerItem,
	type PairServerPoll,
	type PairTransport,
} from "../transport";

const s3: ConnectorConfig = {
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
const ID = "a1b2c3d4e5f60001";

type Side = "initiator" | "responder";
type Closed = { reason: "done" | "cancelled" | "failed" | "expired"; by: Side | null };

/** The server's relay rules, in memory: inboxes, one responder, closing tells both. */
function relay() {
	const sessions = new Map<
		string,
		{
			key: string;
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
		async create(key) {
			const sid = `ABCDEFG${++n}`.slice(-8).replace(/[01IO]/g, "2");
			sessions.set(sid, {
				key,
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
			return { commitment: s.key, expiresAt: 1_000_000 };
		},
		async answer(sid, key) {
			const s = sessions.get(sid);
			if (!s || s.closed) throw new PairServerError("gone");
			if (s.tokens.responder) throw new PairServerError("answered");
			s.tokens.responder = `token-responder-${sid}-xxxx`;
			s.inbox.initiator.push({ kind: "answer", key });
			wake(sid);
			return { token: s.tokens.responder, expiresAt: 1_000_000 };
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
	return { transport, sessions, expire };
}

function engineWith(held: Record<string, ConnectorConfig>, confirmSend?: () => Promise<boolean>) {
	const saved: Array<{ id: string; config: ConnectorConfig }> = [];
	const e = createPairEngine({
		loadConfig: async (id) => held[id] ?? null,
		saveConfig: async (id, config) => {
			saved.push({ id, config });
		},
		confirmSend,
	});
	const engine: DesktopPairing = {
		createInitiator: () => e.createInitiator(),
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
	};
	return { engine, saved };
}

async function until(session: PairSession, step: PairState["step"]): Promise<PairState> {
	for (let i = 0; i < 200; i++) {
		if (session.current.step === step) return session.current;
		await new Promise((r) => setTimeout(r, 0));
	}
	throw new Error(`never reached ${step}, at ${JSON.stringify(session.current)}`);
}

async function started(
	held: Record<string, ConnectorConfig> = { [ID]: s3 },
	heldByResponder: Record<string, ConnectorConfig> = {},
) {
	const r = relay();
	const sender = engineWith(held);
	const receiver = engineWith(heldByResponder);
	const a = new PairSession({ engine: sender.engine, transport: r.transport });
	const b = new PairSession({ engine: receiver.engine, transport: r.transport });
	await a.show();
	const shown = a.current;
	if (shown.step !== "showing") throw new Error("not showing");
	const code = parsePairLink(shown.link) as PairCode;
	return { r, a, b, code, sender, receiver, shown };
}

describe("pair session", () => {
	it("pairs, shows the same check word, and sends only after both confirm", async () => {
		const { a, b, code, receiver } = await started();
		await b.join(code);
		const checkA = await until(a, "check");
		const checkB = await until(b, "check");
		expect(checkA).toEqual(checkB);

		await a.confirm(true);
		expect(a.current.step).toBe("waiting-peer");
		expect(await a.send([{ id: ID, label: "Books" }], "Pixel")).toBe(false);
		await b.confirm(true);
		await until(a, "paired");
		await until(b, "paired");

		expect(await a.send([{ id: ID, label: "Books" }], "Pixel")).toBe(true);
		const received = await until(b, "received");
		if (received.step !== "received") throw new Error("not received");
		expect(JSON.stringify(received)).not.toContain("very-secret-access-key");
		expect(received.connections.items).toHaveLength(1);

		await receiver.engine.saveReceived(received.handle, ID, {
			plainHttpConfirmed: false,
			remember: false,
		});
		expect(receiver.saved).toEqual([{ id: ID, config: s3 }]);
		await b.done();
		expect(await until(a, "ended")).toEqual({ step: "ended", end: "done" });
	});

	it("the joining side sends to the side that showed the code, within the server's message cap", async () => {
		const { a, b, code, sender, r } = await started({}, { [ID]: s3 });
		await b.join(code);
		await until(a, "check");
		await until(b, "check");
		await Promise.all([a.confirm(true), b.confirm(true)]);
		await until(a, "paired");
		await until(b, "paired");
		expect(await b.send([{ id: ID, label: "Books" }], "Desktop")).toBe(true);
		const received = await until(a, "received");
		if (received.step !== "received") throw new Error("not received");
		await sender.engine.saveReceived(received.handle, ID, {
			plainHttpConfirmed: false,
			remember: false,
		});
		expect(sender.saved).toEqual([{ id: ID, config: s3 }]);
		const posted = [...r.sessions.values()][0]?.posted;
		expect(posted?.initiator).toBeLessThanOrEqual(PAIR_MESSAGES_PER_SIDE);
		expect(posted?.responder).toBeLessThanOrEqual(PAIR_MESSAGES_PER_SIDE);
	});

	it("a second tap on Yes while the first is under way changes nothing", async () => {
		const { a, b, code } = await started();
		await b.join(code);
		await until(a, "check");
		await until(b, "check");
		await Promise.all([a.confirm(true), a.confirm(true)]);
		await a.confirm(true);
		expect(a.current.step).toBe("waiting-peer");
		await b.confirm(true);
		await until(a, "paired");
		expect(await a.send([{ id: ID, label: "Books" }], "Pixel")).toBe(true);
		await until(b, "received");
	});

	it("a receiver that cancels after the send tells the sender they were not saved", async () => {
		const { a, b, code } = await started();
		await b.join(code);
		await until(a, "check");
		await until(b, "check");
		await Promise.all([a.confirm(true), b.confirm(true)]);
		await until(a, "paired");
		await a.send([{ id: ID, label: "Books" }], "Pixel");
		await until(b, "received");
		await b.cancel();
		expect(await until(a, "ended")).toEqual({ step: "ended", end: "not-saved" });
	});

	it("No on the check word cancels both sides; nothing was sent", async () => {
		const { a, b, code, r } = await started();
		await b.join(code);
		await until(a, "check");
		await until(b, "check");
		await b.confirm(false);
		expect(b.current).toEqual({ step: "ended", end: "cancelled", detail: undefined });
		expect(await until(a, "ended")).toEqual({ step: "ended", end: "peer-cancelled" });
		const sent = [...r.sessions.values()][0]?.inbox.responder ?? [];
		// Only the initiator's key and proof reached the responder.
		expect(sent).toHaveLength(2);
	});

	it("leaving while the code shows cancels it, and a late scan finds it expired", async () => {
		const { a, b, code } = await started();
		await a.cancel();
		await b.join(code);
		expect(b.current).toEqual({ step: "ended", end: "expired", detail: undefined });
	});

	it("an expired code shows as expired on the showing side and on a late scan", async () => {
		const { a, b, code, r } = await started();
		r.expire(code.sid);
		expect(await until(a, "ended")).toEqual({ step: "ended", end: "expired" });
		await b.join(code);
		expect(b.current).toMatchObject({ end: "expired" });
	});

	it("expires on the showing side's own clock", async () => {
		const r = relay();
		let now = 0;
		const a = new PairSession({
			engine: engineWith({}).engine,
			transport: r.transport,
			now: () => now,
		});
		await a.show();
		a.expireIfDue();
		expect(a.current.step).toBe("showing");
		now = 1_000_000;
		a.expireIfDue();
		expect(a.current).toMatchObject({ step: "ended", end: "expired" });
	});

	it("shows a link on the origin it was given", async () => {
		const a = new PairSession({
			engine: engineWith({}).engine,
			transport: relay().transport,
			linkOrigin: "https://app.lesefluss.dev",
		});
		await a.show();
		expect(a.current).toMatchObject({ step: "showing" });
		if (a.current.step !== "showing") return;
		expect(a.current.link.startsWith("https://app.lesefluss.dev/pair#")).toBe(true);
	});

	it("a second device scanning the same code is told it was used", async () => {
		const { a, b, code, r } = await started();
		await b.join(code);
		await until(a, "check");
		const late = new PairSession({ engine: engineWith({}).engine, transport: r.transport });
		await late.join(code);
		expect(late.current).toMatchObject({ step: "ended", end: "used" });
		expect(a.current.step).toBe("check");
	});

	it("a wrong code fails both sides after one try", async () => {
		const { a, b, code } = await started();
		await b.join({ sid: code.sid, secret: "ABCDEFGHJKLMNPQR" });
		expect(await until(a, "ended")).toMatchObject({ end: "failed" });
		expect(await until(b, "ended")).toMatchObject({ step: "ended" });
	});
});
