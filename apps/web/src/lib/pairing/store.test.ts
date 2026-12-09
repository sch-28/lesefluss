import type { SocialIdentity } from "@lesefluss/core";
import { PAIR_MESSAGES_PER_SIDE, randomCodeText } from "@lesefluss/core/pairing";
import { describe, expect, it } from "vitest";
import type { PairGate } from "./gate";
import { handlePairRequest } from "./http";
import {
	createMemoryPairingStore,
	PAIR_ANSWERS_PER_WINDOW,
	PAIR_LIMIT_WINDOW_MS,
	PAIR_TTL_MS,
} from "./store";

const refuseAll: PairGate = async () => null;

const KEY = "A".repeat(87);
const COMMITMENT = "B".repeat(43);

function setup() {
	let t = 1_000_000;
	const store = createMemoryPairingStore({ now: () => t, pollMs: 5 });
	const advance = (ms: number) => {
		t += ms;
	};
	return { store, advance };
}

function created(store: ReturnType<typeof setup>["store"], user = "u1") {
	const result = store.create(user, COMMITMENT);
	if ("error" in result) throw new Error(result.error);
	return result;
}

function answered(store: ReturnType<typeof setup>["store"], sid: string, user = "u1") {
	const result = store.answer(user, sid, KEY);
	if ("error" in result) throw new Error(result.error);
	return result;
}

describe("pairing store", () => {
	it("relays the answer to the initiator and messages both ways", async () => {
		const { store } = setup();
		const a = created(store);
		expect(store.open("u1", a.sid)).toEqual({ commitment: COMMITMENT, expiresAt: a.expiresAt });
		const b = answered(store, a.sid);
		expect(await store.poll("u1", a.sid, a.token, 0)).toEqual({
			state: "open",
			items: [{ kind: "answer", key: KEY }],
		});
		expect(store.post("u1", a.sid, a.token, "to-b")).toEqual({ ok: true });
		expect(store.post("u1", a.sid, b.token, "to-a")).toEqual({ ok: true });
		expect(await store.poll("u1", a.sid, b.token, 0)).toEqual({
			state: "open",
			items: [{ kind: "message", blob: "to-b" }],
		});
		expect(await store.poll("u1", a.sid, a.token, 1)).toEqual({
			state: "open",
			items: [{ kind: "message", blob: "to-a" }],
		});
	});

	it("wakes a waiting poll as soon as something arrives", async () => {
		const store = createMemoryPairingStore({ pollMs: 10_000 });
		const a = created(store);
		const waiting = store.poll("u1", a.sid, a.token, 0);
		answered(store, a.sid);
		expect(await waiting).toMatchObject({ state: "open", items: [{ kind: "answer" }] });
	});

	it("takes one responder only", () => {
		const { store } = setup();
		const a = created(store);
		answered(store, a.sid);
		expect(store.open("u1", a.sid)).toEqual({ error: "answered" });
		expect(store.answer("u1", a.sid, KEY)).toEqual({ error: "answered" });
	});

	it("serves only the same user and the two participants", async () => {
		const { store } = setup();
		const a = created(store);
		expect(store.open("u2", a.sid)).toEqual({ error: "gone" });
		expect(store.answer("u2", a.sid, KEY)).toEqual({ error: "gone" });
		const b = answered(store, a.sid);
		expect(store.post("u2", a.sid, a.token, "x")).toEqual({ error: "gone" });
		expect(store.post("u1", a.sid, "x".repeat(43), "x")).toEqual({ error: "forbidden" });
		expect(await store.poll("u1", a.sid, "x".repeat(43), 0)).toEqual({ error: "forbidden" });
		expect(store.close("u1", a.sid, "x".repeat(43), "cancelled")).toEqual({ error: "forbidden" });
		expect(store.post("u1", a.sid, b.token, "ok")).toEqual({ ok: true });
	});

	it("refuses messages before the answer and beyond the cap", () => {
		const { store } = setup();
		const a = created(store);
		expect(store.post("u1", a.sid, a.token, "x")).toEqual({ error: "gone" });
		answered(store, a.sid);
		for (let i = 0; i < PAIR_MESSAGES_PER_SIDE; i++) {
			expect(store.post("u1", a.sid, a.token, "x")).toEqual({ ok: true });
		}
		expect(store.post("u1", a.sid, a.token, "x")).toEqual({ error: "full" });
	});

	it("closes on cancel, tells the peer and keeps nothing of the exchange", async () => {
		const { store } = setup();
		const a = created(store);
		const b = answered(store, a.sid);
		store.post("u1", a.sid, a.token, "secret-blob");
		expect(store.close("u1", a.sid, b.token, "cancelled")).toEqual({ ok: true });
		expect(await store.poll("u1", a.sid, a.token, 0)).toEqual({
			state: "closed",
			reason: "cancelled",
			byPeer: true,
		});
		expect(await store.poll("u1", a.sid, b.token, 0)).toEqual({
			state: "closed",
			reason: "cancelled",
			byPeer: false,
		});
		expect(store.post("u1", a.sid, a.token, "x")).toEqual({ error: "gone" });
		expect(store.open("u1", a.sid)).toEqual({ error: "gone" });
	});

	it("closes after a failed proof and after the final ack", async () => {
		const { store } = setup();
		const first = created(store);
		answered(store, first.sid);
		store.close("u1", first.sid, first.token, "failed");
		expect(await store.poll("u1", first.sid, first.token, 0)).toMatchObject({ reason: "failed" });
		const second = created(store);
		const b = answered(store, second.sid);
		store.close("u1", second.sid, b.token, "done");
		expect(await store.poll("u1", second.sid, second.token, 0)).toMatchObject({
			state: "closed",
			reason: "done",
		});
	});

	it("expires after five minutes and forgets the session after a grace period", async () => {
		const { store, advance } = setup();
		const a = created(store);
		advance(PAIR_TTL_MS);
		expect(store.open("u1", a.sid)).toEqual({ error: "gone" });
		expect(await store.poll("u1", a.sid, a.token, 0)).toEqual({
			state: "closed",
			reason: "expired",
			byPeer: false,
		});
		advance(60_000);
		store.sweep();
		expect(store.size()).toBe(0);
	});

	it("a new code replaces the user's older open one, so retrying never runs into a limit", async () => {
		const { store } = setup();
		let last = created(store);
		for (let i = 0; i < 50; i++) {
			const next = created(store);
			expect(store.open("u1", last.sid)).toEqual({ error: "gone" });
			last = next;
		}
		expect(store.size()).toBe(1);
		expect(store.open("u1", last.sid)).toMatchObject({ commitment: COMMITMENT });
		expect("sid" in store.create("u2", COMMITMENT)).toBe(true);
		expect(store.open("u1", last.sid)).toMatchObject({ commitment: COMMITMENT });
	});

	it("tells the device still showing a replaced code at once, not when its poll times out", async () => {
		let t = 1_000_000;
		const store = createMemoryPairingStore({ now: () => t, pollMs: 60_000 });
		const a = store.create("u1", COMMITMENT);
		if ("error" in a) throw new Error(a.error);
		const waiting = store.poll("u1", a.sid, a.token, 0);
		t += 1;
		store.create("u1", COMMITMENT);
		expect(await waiting).toEqual({ state: "closed", reason: "cancelled", byPeer: false });
	});

	it("leaves an older code that another device already joined running: a new code is another pairing", async () => {
		const { store } = setup();
		const a = created(store);
		const b = answered(store, a.sid);
		created(store);
		expect(await store.poll("u1", a.sid, b.token, 0)).toEqual({ state: "open", items: [] });
		expect(store.size()).toBe(2);
	});

	it("keeps only one joined older code running, so create, join, create cannot pile sessions up", async () => {
		const { store, advance } = setup();
		const a = created(store);
		const ra = answered(store, a.sid);
		const b = created(store);
		const rb = answered(store, b.sid);
		created(store);
		expect(await store.poll("u1", a.sid, ra.token, 0)).toMatchObject({ state: "closed" });
		expect(await store.poll("u1", b.sid, rb.token, 0)).toEqual({ state: "open", items: [] });
		for (let i = 0; i < 20; i++) answered(store, created(store).sid);
		created(store);
		// Closed ones linger for one grace period, long enough for the other side's next poll.
		advance(60_000);
		store.sweep();
		expect(store.size()).toBe(2);
	});

	it("never limits answers to one's own codes", () => {
		const { store } = setup();
		for (let i = 0; i < PAIR_ANSWERS_PER_WINDOW * 2; i++) {
			expect(store.answer("u1", "NOSUCHID", KEY)).toEqual({ error: "gone" });
		}
		for (let i = 0; i < PAIR_ANSWERS_PER_WINDOW * 2; i++) {
			const a = created(store);
			expect("token" in store.answer("u1", a.sid, KEY)).toBe(true);
		}
	});
});

describe("pairing requests", () => {
	const post = (body: unknown, size?: number) =>
		new Request("https://lesefluss.app/api/pair/x", {
			method: "POST",
			headers: size ? { "content-length": String(size) } : {},
			body: JSON.stringify(body),
		});

	it("refuses unknown actions, bad bodies and oversized blobs", async () => {
		const { store } = setup();
		expect((await handlePairRequest(store, refuseAll, "u1", "list", post({}))).status).toBe(404);
		expect(
			(await handlePairRequest(store, refuseAll, "u1", "create", post({ commitment: "short" })))
				.status,
		).toBe(400);
		const response = await handlePairRequest(
			store,
			refuseAll,
			"u1",
			"create",
			post({ commitment: COMMITMENT }),
		);
		expect(response.status).toBe(200);
		const { sid, token } = await response.json();
		answered(store, sid);
		const big = { sid, token, blob: "x".repeat(70 * 1024) };
		expect((await handlePairRequest(store, refuseAll, "u1", "send", post(big))).status).toBe(413);
		expect(
			(
				await handlePairRequest(
					store,
					refuseAll,
					"u1",
					"send",
					post({ sid, token, blob: "x".repeat(64 * 1024 + 1) }),
				)
			).status,
		).toBe(400);
	});

	it("answers another user's session and a stranger's token as gone", async () => {
		const { store } = setup();
		const a = created(store);
		expect(
			(await handlePairRequest(store, refuseAll, "u2", "open", post({ sid: a.sid }))).status,
		).toBe(410);
		answered(store, a.sid);
		const stranger = { sid: a.sid, token: "x".repeat(43), after: 0 };
		expect(
			(await handlePairRequest(store, refuseAll, "u1", "receive", post(stranger))).status,
		).toBe(410);
		expect(
			(await handlePairRequest(store, refuseAll, "u1", "open", post({ sid: a.sid }))).status,
		).toBe(409);
	});
});

describe("pairing between two accounts", () => {
	const post = (body: unknown) =>
		new Request("https://lesefluss.app/api/pair/x", { method: "POST", body: JSON.stringify(body) });
	const who = (userId: string): SocialIdentity => ({
		userId,
		handle: `h-${userId}`,
		name: `Name ${userId}`,
		avatarUrl: null,
	});
	/** u1 and u2 are friends; everyone else is refused. */
	function friends() {
		const asked: Array<[string, string]> = [];
		let admit = true;
		const gate: PairGate = async (initiator, joiner) => {
			asked.push([initiator, joiner]);
			const pair = [initiator, joiner].sort().join();
			return admit && pair === "u1,u2" ? { initiator: who(initiator), joiner: who(joiner) } : null;
		};
		return { gate, asked, refuse: () => (admit = false) };
	}
	async function accountSession(store: ReturnType<typeof setup>["store"], gate: PairGate) {
		const res = await handlePairRequest(
			store,
			gate,
			"u1",
			"create",
			post({ commitment: COMMITMENT, scope: "account" }),
		);
		expect(res.status).toBe(200);
		return (await res.json()) as { sid: string; token: string };
	}
	const ACCEPTS = { accepts: ["account"] };

	it("lets a friend open and answer, tells each side who the other is, and relays both ways", async () => {
		const { store } = setup();
		const { gate, asked } = friends();
		const a = await accountSession(store, gate);
		const opened = await handlePairRequest(
			store,
			gate,
			"u2",
			"open",
			post({ sid: a.sid, ...ACCEPTS }),
		);
		expect(opened.status).toBe(200);
		expect(await opened.json()).toMatchObject({
			commitment: COMMITMENT,
			scope: "account",
			peer: who("u1"),
			you: who("u2"),
		});
		const answer = await handlePairRequest(
			store,
			gate,
			"u2",
			"answer",
			post({ sid: a.sid, key: KEY }),
		);
		expect(answer.status).toBe(200);
		const b = (await answer.json()) as { token: string };
		expect(asked).toEqual([
			["u1", "u2"],
			["u1", "u2"],
		]);
		expect(await store.poll("u1", a.sid, a.token, 0)).toEqual({
			state: "open",
			items: [{ kind: "answer", key: KEY, peer: who("u2"), you: who("u1") }],
		});
		expect(store.post("u2", a.sid, b.token, "to the sharer")).toEqual({ ok: true });
		expect(store.post("u1", a.sid, a.token, "to the friend")).toEqual({ ok: true });
		expect(await store.poll("u2", a.sid, b.token, 0)).toEqual({
			state: "open",
			items: [{ kind: "message", blob: "to the friend" }],
		});
		expect(await store.poll("u1", a.sid, a.token, 1)).toEqual({
			state: "open",
			items: [{ kind: "message", blob: "to the sharer" }],
		});
		expect(store.post("u1", a.sid, b.token, "posing as the friend")).toEqual({
			error: "forbidden",
		});
	});

	it("lets the friend decline before answering, which ends the session for the sharer at once", async () => {
		const { store } = setup();
		const { gate } = friends();
		const a = await accountSession(store, gate);
		const decline = (userId: string) =>
			handlePairRequest(store, gate, userId, "decline", post({ sid: a.sid }));
		expect((await decline("u3")).status).toBe(410);
		expect((await decline("u1")).status).toBe(410);
		expect((await decline("u2")).status).toBe(200);
		expect(await store.poll("u1", a.sid, a.token, 0)).toEqual({
			state: "closed",
			reason: "cancelled",
			byPeer: true,
		});
		expect((await decline("u2")).status).toBe(410);
	});

	it("refuses a decline once the session was answered, and on a same-account session", async () => {
		const { store } = setup();
		const { gate } = friends();
		const a = await accountSession(store, gate);
		await handlePairRequest(store, gate, "u2", "answer", post({ sid: a.sid, key: KEY }));
		const declined = await handlePairRequest(store, gate, "u2", "decline", post({ sid: a.sid }));
		expect(declined.status).toBe(409);
		const own = store.create("u1", COMMITMENT);
		if ("error" in own) throw new Error(own.error);
		const res = await handlePairRequest(store, gate, "u1", "decline", post({ sid: own.sid }));
		expect(res.status).toBe(410);
		expect(store.isOwnSession("u1", own.sid)).toBe(true);
	});

	it("answers a non-friend as if the session did not exist, at open and at answer", async () => {
		const { store } = setup();
		const { gate } = friends();
		const a = await accountSession(store, gate);
		for (const action of ["open", "answer"]) {
			const ask = async (sid: string) => {
				const res = await handlePairRequest(
					store,
					gate,
					"u3",
					action,
					post({ sid, key: KEY, ...ACCEPTS }),
				);
				return { status: res.status, body: await res.json() };
			};
			const refused = await ask(a.sid);
			expect(refused.status).toBe(410);
			expect(refused).toEqual(await ask(randomCodeText(8)));
		}
		expect(store.open("u2", a.sid)).toEqual({ error: "gone" });
	});

	it("asks the gate again at answer, so a friendship ended after open refuses the answer", async () => {
		const { store } = setup();
		const { gate, refuse } = friends();
		const a = await accountSession(store, gate);
		expect(
			(await handlePairRequest(store, gate, "u2", "open", post({ sid: a.sid, ...ACCEPTS }))).status,
		).toBe(200);
		refuse();
		expect(
			(await handlePairRequest(store, gate, "u2", "answer", post({ sid: a.sid, key: KEY }))).status,
		).toBe(410);
		expect(await store.poll("u1", a.sid, a.token, 0)).toEqual({ state: "open", items: [] });
	});

	it("tells a friend on an old app to update, and a stranger on one that the session is gone", async () => {
		const { store } = setup();
		const { gate } = friends();
		const a = await accountSession(store, gate);
		const old = await handlePairRequest(store, gate, "u2", "open", post({ sid: a.sid }));
		expect(old.status).toBe(426);
		expect(await old.json()).toEqual({ error: "update_required" });
		expect((await handlePairRequest(store, gate, "u3", "open", post({ sid: a.sid }))).status).toBe(
			410,
		);
	});

	it("does not let the sharer join its own account session, nor a friend join a same-account one", async () => {
		const { store } = setup();
		const { gate, asked } = friends();
		const a = await accountSession(store, gate);
		expect(
			(await handlePairRequest(store, gate, "u1", "open", post({ sid: a.sid, ...ACCEPTS }))).status,
		).toBe(410);
		const own = created(store);
		expect(
			(await handlePairRequest(store, gate, "u2", "open", post({ sid: own.sid, ...ACCEPTS })))
				.status,
		).toBe(410);
		expect(asked).toEqual([]);
	});

	it("limits joins to another account's codes, charged before the gate, never one's own", async () => {
		const { store, advance } = setup();
		const { gate, asked } = friends();
		const a = await accountSession(store, gate);
		const own = created(store, "u3");
		answered(store, own.sid, "u3");
		for (let i = 0; i < PAIR_ANSWERS_PER_WINDOW; i++) {
			await handlePairRequest(store, gate, "u3", "open", post({ sid: a.sid, ...ACCEPTS }));
		}
		const limited = [
			["open", a.sid],
			["answer", a.sid],
			["open", randomCodeText(8)],
			// A spent budget refuses every sid alike, so it never tells which codes are live.
			["answer", randomCodeText(8)],
		];
		for (const [action, sid] of limited) {
			const response = await handlePairRequest(
				store,
				gate,
				"u3",
				action,
				post({ sid, key: KEY, ...ACCEPTS }),
			);
			expect(response.status).toBe(429);
		}
		expect(asked).toHaveLength(PAIR_ANSWERS_PER_WINDOW);
		const other = created(store, "u3");
		const open = await handlePairRequest(store, gate, "u3", "open", post({ sid: other.sid }));
		expect(open.status).toBe(200);
		const answer = await handlePairRequest(
			store,
			gate,
			"u3",
			"answer",
			post({ sid: other.sid, key: KEY }),
		);
		expect(answer.status).toBe(200);
		const ownShare = await handlePairRequest(
			store,
			gate,
			"u3",
			"create",
			post({ commitment: COMMITMENT, scope: "account" }),
		);
		const { sid: ownShareSid } = (await ownShare.json()) as { sid: string };
		const ownShareAnswer = await handlePairRequest(
			store,
			gate,
			"u3",
			"answer",
			post({ sid: ownShareSid, key: KEY }),
		);
		expect(ownShareAnswer.status).toBe(410);
		const friend = await handlePairRequest(
			store,
			gate,
			"u2",
			"open",
			post({ sid: a.sid, ...ACCEPTS }),
		);
		expect(friend.status).toBe(200);
		advance(PAIR_LIMIT_WINDOW_MS);
		const fresh = await accountSession(store, gate);
		const later = await handlePairRequest(
			store,
			gate,
			"u3",
			"open",
			post({ sid: fresh.sid, ...ACCEPTS }),
		);
		expect(later.status).toBe(410);
		expect(asked).toHaveLength(PAIR_ANSWERS_PER_WINDOW + 2);
	});

	it("a new friend share replaces the older one and leaves the own-devices code alone", async () => {
		const { store } = setup();
		const { gate } = friends();
		const own = created(store);
		const first = await accountSession(store, gate);
		const second = await accountSession(store, gate);
		expect(store.peekAccountInitiator(first.sid)).toBeNull();
		expect(store.peekAccountInitiator(second.sid)).toEqual({ initiatorUserId: "u1" });
		expect(store.open("u1", own.sid)).toMatchObject({ commitment: COMMITMENT });
		expect(store.size()).toBe(2);
	});

	it("keeps one open code per scope: a new own-devices code leaves a friend's share alone", async () => {
		const { store } = setup();
		const { gate } = friends();
		const own = created(store);
		const shared = await accountSession(store, gate);
		const again = await handlePairRequest(
			store,
			gate,
			"u1",
			"create",
			post({ commitment: COMMITMENT }),
		);
		expect(again.status).toBe(200);
		expect(store.open("u1", own.sid)).toEqual({ error: "gone" });
		expect(store.peekAccountInitiator(shared.sid)).toEqual({ initiatorUserId: "u1" });
	});

	it("keeps a same-account session out of reach of an account session's responder", async () => {
		const { store } = setup();
		const { gate } = friends();
		const own = created(store);
		const ownB = answered(store, own.sid);
		expect(store.post("u2", own.sid, ownB.token, "x")).toEqual({ error: "gone" });
		const a = await accountSession(store, gate);
		const answer = await handlePairRequest(
			store,
			gate,
			"u2",
			"answer",
			post({ sid: a.sid, key: KEY }),
		);
		const b = (await answer.json()) as { token: string };
		expect(store.post("u2", own.sid, b.token, "x")).toEqual({ error: "gone" });
		expect(store.post("u3", a.sid, b.token, "x")).toEqual({ error: "gone" });
	});
});
