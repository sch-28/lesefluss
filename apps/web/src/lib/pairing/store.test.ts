import { PAIR_MESSAGES_PER_SIDE } from "@lesefluss/core/pairing";
import { describe, expect, it } from "vitest";
import { handlePairRequest } from "./http";
import {
	createMemoryPairingStore,
	PAIR_ANSWERS_PER_WINDOW,
	PAIR_CREATES_PER_WINDOW,
	PAIR_LIMIT_WINDOW_MS,
	PAIR_TTL_MS,
} from "./store";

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

	it("limits open sessions and creates per user", () => {
		const { store, advance } = setup();
		const first = created(store);
		created(store);
		expect(store.create("u1", COMMITMENT)).toEqual({ error: "limit" });
		expect("sid" in store.create("u2", COMMITMENT)).toBe(true);
		const b = answered(store, first.sid);
		store.close("u1", first.sid, b.token, "done");
		for (let i = 2; i < PAIR_CREATES_PER_WINDOW; i++) {
			const session = created(store);
			store.close("u1", session.sid, session.token, "cancelled");
		}
		expect(store.create("u1", COMMITMENT)).toEqual({ error: "limit" });
		advance(PAIR_LIMIT_WINDOW_MS);
		expect("sid" in store.create("u1", COMMITMENT)).toBe(true);
	});

	it("limits answers per user, not for everyone", () => {
		const { store } = setup();
		for (let i = 0; i < PAIR_ANSWERS_PER_WINDOW; i++) {
			expect(store.answer("u1", "NOSUCHID", KEY)).toEqual({ error: "gone" });
		}
		const a = created(store);
		expect(store.answer("u1", a.sid, KEY)).toEqual({ error: "limit" });
		const b = created(store, "u2");
		expect("token" in store.answer("u2", b.sid, KEY)).toBe(true);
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
		expect((await handlePairRequest(store, "u1", "list", post({}))).status).toBe(404);
		expect(
			(await handlePairRequest(store, "u1", "create", post({ commitment: "short" }))).status,
		).toBe(400);
		const response = await handlePairRequest(
			store,
			"u1",
			"create",
			post({ commitment: COMMITMENT }),
		);
		expect(response.status).toBe(200);
		const { sid, token } = await response.json();
		answered(store, sid);
		const big = { sid, token, blob: "x".repeat(70 * 1024) };
		expect((await handlePairRequest(store, "u1", "send", post(big))).status).toBe(413);
		expect(
			(
				await handlePairRequest(
					store,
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
		expect((await handlePairRequest(store, "u2", "open", post({ sid: a.sid }))).status).toBe(410);
		answered(store, a.sid);
		const stranger = { sid: a.sid, token: "x".repeat(43), after: 0 };
		expect((await handlePairRequest(store, "u1", "receive", post(stranger))).status).toBe(410);
		expect((await handlePairRequest(store, "u1", "open", post({ sid: a.sid }))).status).toBe(409);
	});
});
