import { describe, expect, it, vi } from "vitest";
import type { ConnectorConfig } from "../connectors";
import {
	createPairEngine,
	encodeConfirm,
	encodeConnections,
	newPairKeyPair,
	newPairSecret,
	PairChannel,
	type PairCode,
	type PairEngineDeps,
	PairRefusedError,
	pairKeyCommitment,
	randomCodeText,
} from "../pairing";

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
const opdsHttp: ConnectorConfig = {
	kind: "opds",
	catalogUrl: "http://192.168.1.5:5000/opds",
	username: "me",
	password: "hunter22",
	plainHttpConfirmed: true,
};

function deps(held: Record<string, ConnectorConfig> = {}, confirm = true) {
	const saved: Array<{ id: string; config: ConnectorConfig; remember: boolean }> = [];
	const confirmSend = vi.fn(async () => confirm);
	const d: PairEngineDeps = {
		loadConfig: async (id) => held[id] ?? null,
		saveConfig: async (id, config, { remember }) => {
			saved.push({ id, config, remember });
		},
		confirmSend,
	};
	return { deps: d, saved, confirmSend };
}

async function pair(senderHeld: Record<string, ConnectorConfig>, confirm = true) {
	const sender = deps(senderHeld, confirm);
	const receiver = deps();
	const a = createPairEngine(sender.deps);
	const b = createPairEngine(receiver.deps);
	const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
	const init = await a.createInitiator();
	const resp = await b.createResponder({ code, commitment: init.commitment });
	const revealed = await a.revealKey(init.handle, { code, key: resp.key });
	const proved = await b.acceptReveal(resp.handle, revealed);
	const accepted = await a.acceptProof(init.handle, proved.proof);
	if (!accepted.ok) throw new Error("not accepted");
	expect(await b.verifyInitiator(resp.handle, accepted.proof)).toBe(true);
	expect(accepted.checkWord).toBe(proved.checkWord);
	return { a, b, ha: init.handle, hb: resp.handle, sender, receiver, checkWord: proved.checkWord };
}

async function confirmBoth(p: Awaited<ReturnType<typeof pair>>) {
	expect(await p.b.open(p.hb, await p.a.sealConfirm(p.ha))).toEqual({ kind: "confirm" });
	expect(await p.a.open(p.ha, await p.b.sealConfirm(p.hb))).toEqual({ kind: "confirm" });
}

describe("pair engine", () => {
	it("sends connections after both confirm; the page sees no keys, the store gets them", async () => {
		const p = await pair({ a1b2c3d4e5f60001: s3, a1b2c3d4e5f60002: opdsHttp });
		await confirmBoth(p);
		const blob = await p.a.sealConnections(p.ha, {
			items: [
				{ id: "a1b2c3d4e5f60001", label: "Books" },
				{ id: "a1b2c3d4e5f60002", label: "Kavita" },
			],
			device: "Pixel",
		});
		expect(p.sender.confirmSend).toHaveBeenCalledWith({
			checkWord: p.checkWord,
			recipient: null,
			connections: [
				{ label: "Books (s3.example.com)", access: "own-key", keyEnd: null },
				{ label: "Kavita (192.168.1.5:5000)", access: "own-key", keyEnd: null },
			],
		});
		if (!blob) throw new Error("no blob");
		const opened = await p.b.open(p.hb, blob);
		expect(JSON.stringify(opened)).not.toContain("very-secret-access-key");
		expect(JSON.stringify(opened)).not.toContain("hunter22");
		if (opened.kind !== "connections") throw new Error("wrong kind");
		expect(opened.device).toBe("Pixel");
		expect(opened.items.map((i) => i.ok && i.connection.plainHttp)).toEqual([false, true]);

		await p.b.saveReceived(p.hb, "a1b2c3d4e5f60001", { plainHttpConfirmed: false, remember: true });
		await expect(
			p.b.saveReceived(p.hb, "a1b2c3d4e5f60002", { plainHttpConfirmed: false, remember: false }),
		).rejects.toBeInstanceOf(PairRefusedError);
		await p.b.saveReceived(p.hb, "a1b2c3d4e5f60002", { plainHttpConfirmed: true, remember: false });
		expect(p.receiver.saved).toEqual([
			{ id: "a1b2c3d4e5f60001", config: s3, remember: true },
			{ id: "a1b2c3d4e5f60002", config: opdsHttp, remember: false },
		]);
		// Saved once only.
		await expect(
			p.b.saveReceived(p.hb, "a1b2c3d4e5f60001", { plainHttpConfirmed: false, remember: false }),
		).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("seals nothing before both sides confirmed the check word", async () => {
		const p = await pair({ a1b2c3d4e5f60001: s3 });
		await p.b.open(p.hb, await p.a.sealConfirm(p.ha));
		await expect(
			p.a.sealConnections(p.ha, {
				items: [{ id: "a1b2c3d4e5f60001", label: "Books" }],
				device: "x",
			}),
		).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("sends nothing when the send confirmation says no", async () => {
		const p = await pair({ a1b2c3d4e5f60001: s3 }, false);
		await confirmBoth(p);
		expect(
			await p.a.sealConnections(p.ha, {
				items: [{ id: "a1b2c3d4e5f60001", label: "Books" }],
				device: "x",
			}),
		).toBeNull();
	});

	it("refuses a wrong code after one try and forgets the pairing", async () => {
		const a = createPairEngine(deps().deps);
		const b = createPairEngine(deps().deps);
		const sid = randomCodeText(8);
		const init = await a.createInitiator();
		const resp = await b.createResponder({
			code: { sid, secret: newPairSecret() },
			commitment: init.commitment,
		});
		const code = { sid, secret: newPairSecret() };
		const proved = await b.acceptReveal(
			resp.handle,
			await a.revealKey(init.handle, { code, key: resp.key }),
		);
		expect(await a.acceptProof(init.handle, proved.proof)).toEqual({ ok: false });
		await expect(a.sealConfirm(init.handle)).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("refuses a revealed key that does not match the commitment", async () => {
		const a = createPairEngine(deps().deps);
		const b = createPairEngine(deps().deps);
		const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
		const init = await a.createInitiator();
		const resp = await b.createResponder({ code, commitment: init.commitment });
		const other = await newPairKeyPair();
		await expect(b.acceptReveal(resp.handle, other.publicKey)).rejects.toBeInstanceOf(
			PairRefusedError,
		);
		await expect(b.verifyInitiator(resp.handle, "x")).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("reveals the initiator's key only once the responder's key is fixed, and only once", async () => {
		const a = createPairEngine(deps().deps);
		const b = createPairEngine(deps().deps);
		const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
		const init = await a.createInitiator();
		expect(JSON.stringify(init)).not.toMatch(/[A-Za-z0-9_-]{87}/);
		const resp = await b.createResponder({ code, commitment: init.commitment });
		const key = await a.revealKey(init.handle, { code, key: resp.key });
		expect(await pairKeyCommitment(key)).toBe(init.commitment);
		await expect(a.revealKey(init.handle, { code, key: resp.key })).rejects.toBeInstanceOf(
			PairRefusedError,
		);
	});

	it("refuses an unknown handle and caps open pairings", async () => {
		const a = createPairEngine(deps().deps);
		await expect(a.sealConfirm("nope")).rejects.toBeInstanceOf(PairRefusedError);
		for (let i = 0; i < 4; i++) await a.createInitiator();
		await expect(a.createInitiator()).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("drops pairings a reloaded page left behind once they are past any session's life", async () => {
		let now = 0;
		const a = createPairEngine({ ...deps().deps, now: () => now });
		const old = await a.createInitiator();
		for (let i = 0; i < 3; i++) await a.createInitiator();
		now = 10 * 60_000 + 1;
		await expect(a.createInitiator()).resolves.toMatchObject({ handle: expect.any(String) });
		await expect(a.sealConfirm(old.handle)).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("fails on a tampered message and drops the pairing", async () => {
		const p = await pair({ a1b2c3d4e5f60001: s3 });
		const blob = JSON.parse(await p.a.sealConfirm(p.ha));
		blob.d = `${blob.d.slice(0, -2)}AA`;
		await expect(p.b.open(p.hb, JSON.stringify(blob))).rejects.toBeInstanceOf(PairRefusedError);
		await expect(p.b.sealConfirm(p.hb)).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("does not send a connection this device has no keys for", async () => {
		const p = await pair({});
		await confirmBoth(p);
		await expect(
			p.a.sealConnections(p.ha, {
				items: [{ id: "a1b2c3d4e5f60001", label: "Books" }],
				device: "x",
			}),
		).rejects.toThrow("Books is not connected on this device");
	});
	it("opens no connections a peer sends before this side confirmed the check word", async () => {
		const receiver = deps();
		const b = createPairEngine(receiver.deps);
		const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
		const peerKeys = await newPairKeyPair();
		const resp = await b.createResponder({
			code,
			commitment: await pairKeyCommitment(peerKeys.publicKey),
		});
		const proved = await b.acceptReveal(resp.handle, peerKeys.publicKey);
		// A peer that skips its own guard, driven straight through the channel.
		const peer = await PairChannel.derive({
			role: "initiator",
			code,
			privateKey: peerKeys.privateKey,
			initiatorKey: peerKeys.publicKey,
			responderKey: resp.key,
		});
		expect(await peer.checkPeerProof(proved.proof)).toBe(true);
		expect(await b.verifyInitiator(resp.handle, await peer.ownProof())).toBe(true);
		expect(await b.open(resp.handle, await peer.seal(encodeConfirm(), false))).toEqual({
			kind: "confirm",
		});
		const connections = encodeConnections("Desktop app", [
			{ id: "a1b2c3d4e5f60001", kind: "s3", label: "Books", access: "own-key", config: s3 },
		]);
		await expect(b.open(resp.handle, await peer.seal(connections, true))).rejects.toBeInstanceOf(
			PairRefusedError,
		);
		await expect(b.sealConfirm(resp.handle)).rejects.toBeInstanceOf(PairRefusedError);
		expect(receiver.saved).toEqual([]);
	});
});
