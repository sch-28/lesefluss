import type { SocialIdentity } from "@lesefluss/core";
import type { ConnectorConfig } from "@lesefluss/core/connectors";
import {
	PAIR_MESSAGES_PER_SIDE,
	type PairCode,
	PairOwnKeyError,
	parsePairLink,
} from "@lesefluss/core/pairing";
import { describe, expect, it } from "vitest";
import { PairSession } from "../session";
import { engineWith, ID, JAN, MIA, relay, s3, until } from "./pair-relay";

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

	it("a session the server lost while the code runs ends as lost on both sides, not as expired", async () => {
		const r = relay();
		const now = () => 0;
		const a = new PairSession({
			engine: engineWith({ [ID]: s3 }).engine,
			transport: r.transport,
			now,
		});
		const b = new PairSession({ engine: engineWith({}).engine, transport: r.transport, now });
		await a.show();
		if (a.current.step !== "showing") throw new Error("not showing");
		await b.join(parsePairLink(a.current.link) as PairCode);
		await until(a, "check");
		await until(b, "check");
		r.restart();
		const lost = { step: "ended", end: "failed", detail: expect.stringContaining("was lost") };
		expect(await until(a, "ended")).toEqual(lost);
		expect(await until(b, "ended")).toEqual(lost);
	});

	it("a code the server lost before anyone scanned it ends as lost, not as expired", async () => {
		const r = relay();
		const a = new PairSession({
			engine: engineWith({}).engine,
			transport: r.transport,
			now: () => 0,
		});
		await a.show();
		r.restart();
		expect(await until(a, "ended")).toMatchObject({
			end: "failed",
			detail: expect.stringContaining("was lost"),
		});
	});

	it("a code the server no longer knows after its countdown ran out still ends as expired", async () => {
		const r = relay();
		let now = 0;
		const a = new PairSession({
			engine: engineWith({}).engine,
			transport: r.transport,
			now: () => now,
		});
		await a.show();
		now = 1_000_000;
		r.restart();
		expect(await until(a, "ended")).toMatchObject({ end: "expired" });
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

	describe("to another account (LESE-368)", () => {
		async function shared(
			people: { initiator: SocialIdentity; responder: SocialIdentity } | null,
			signedIn = { a: JAN.userId, b: MIA.userId },
		) {
			const r = relay(people);
			const sender = engineWith({ [ID]: s3 });
			const receiver = engineWith({});
			const a = new PairSession({
				engine: sender.engine,
				transport: r.transport,
				ownUserId: async () => signedIn.a,
			});
			const b = new PairSession({
				engine: receiver.engine,
				transport: r.transport,
				ownUserId: async () => signedIn.b,
			});
			await a.show("account");
			const shown = a.current;
			if (shown.step !== "showing") throw new Error("not showing");
			return { r, a, b, code: parsePairLink(shown.link) as PairCode, receiver };
		}

		async function paired() {
			const run = await shared({ initiator: JAN, responder: MIA });
			await run.b.join(run.code);
			await run.b.acceptSender(true);
			await until(run.a, "check");
			await until(run.b, "check");
			await Promise.all([run.a.confirm(true), run.b.confirm(true)]);
			await until(run.a, "paired");
			await until(run.b, "paired");
			return run;
		}

		it("names the sharer before answering, then each side sees the other in the check", async () => {
			const { a, b, code, r } = await shared({ initiator: JAN, responder: MIA });
			await b.join(code);
			expect(b.current).toEqual({ step: "confirm-sender", peer: JAN });
			expect([...r.sessions.values()][0]?.tokens.responder).toBeNull();

			await b.acceptSender(true);
			expect(await until(a, "check")).toMatchObject({ peer: MIA });
			expect(await until(b, "check")).toMatchObject({ peer: JAN });
		});

		it("No to the sharer answers nothing and ends the session on both sides at once", async () => {
			const { a, b, code, r } = await shared({ initiator: JAN, responder: MIA });
			await b.join(code);
			await b.acceptSender(false);
			expect(b.current).toEqual({ step: "ended", end: "cancelled" });
			expect([...r.sessions.values()][0]?.tokens.responder).toBeNull();
			expect(await until(a, "ended")).toMatchObject({ end: "peer-cancelled" });
		});

		it("leaving at the sharer's name also ends it for the sharer", async () => {
			const { a, b, code } = await shared({ initiator: JAN, responder: MIA });
			await b.join(code);
			await b.cancel();
			expect(await until(a, "ended")).toMatchObject({ end: "peer-cancelled" });
		});

		it("fails when the relay names another account as the joining one", async () => {
			const { a, b, code } = await shared(
				{ initiator: JAN, responder: MIA },
				{ a: JAN.userId, b: "user-someone-else" },
			);
			await b.join(code);
			expect(b.current).toMatchObject({ step: "ended", end: "failed" });
			expect(a.current.step).toBe("showing");
		});

		it("fails when the relay names another account as the sharer", async () => {
			const { a, b, code } = await shared(
				{ initiator: JAN, responder: MIA },
				{ a: "user-someone-else", b: MIA.userId },
			);
			await b.join(code);
			await b.acceptSender(true);
			expect(await until(a, "ended")).toMatchObject({ end: "failed" });
		});

		it("fails an account code when the signed-in account is unknown", async () => {
			const r = relay({ initiator: JAN, responder: MIA });
			const a = new PairSession({
				engine: engineWith({ [ID]: s3 }).engine,
				transport: r.transport,
			});
			await a.show("account");
			const shown = a.current;
			if (shown.step !== "showing") throw new Error("not showing");
			const b = new PairSession({ engine: engineWith({}).engine, transport: r.transport });
			await b.join(parsePairLink(shown.link) as PairCode);
			expect(b.current).toMatchObject({ step: "ended", end: "failed" });
		});

		it("an account code without the relay's names fails instead of pairing blind", async () => {
			const { b, code } = await shared(null);
			await b.join(code);
			expect(b.current).toMatchObject({ step: "ended", end: "failed" });
		});

		it("sends a key made for her, and names the sharer on the received side", async () => {
			const { a, b } = await paired();
			const sent = await a.send([{ id: ID, label: "Books" }], "Pixel", {
				[ID]: { accessKeyId: "AKIAFORMIA", secretAccessKey: "mias-own-secret" },
			});
			expect(sent).toBe(true);
			const received = await until(b, "received");
			if (received.step !== "received") throw new Error("not received");
			expect(received.peer).toEqual(JAN);
			expect(received.connections.items[0]).toMatchObject({
				ok: true,
				connection: { access: "other-key" },
			});
		});

		it("an own key typed as the different key is refused and the pairing stays open for another", async () => {
			const { a, b } = await paired();
			const refused = a.send([{ id: ID, label: "Books" }], "Pixel", {
				[ID]: { accessKeyId: "AKIAOTHER", secretAccessKey: s3.secretAccessKey },
			});
			await expect(refused).rejects.toBeInstanceOf(PairOwnKeyError);
			expect(a.current.step).toBe("paired");

			const sent = await a.send([{ id: ID, label: "Books" }], "Pixel", {
				[ID]: { accessKeyId: "AKIAFORMIA", secretAccessKey: "mias-own-secret" },
			});
			expect(sent).toBe(true);
			await until(b, "received");
		});

		it("any other refusal ends the pairing on both sides instead of leaving her waiting", async () => {
			const { a, b } = await paired();
			const sent = await a.send([{ id: ID, label: "Books" }], "Pixel", {
				"0000000000000000": { accessKeyId: "AKIAFORMIA", secretAccessKey: "mias-own-secret" },
			});
			expect(sent).toBe(true);
			expect(a.current).toMatchObject({ step: "ended", end: "failed" });
			await until(b, "ended");
		});
	});
});
