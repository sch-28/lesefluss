import { describe, expect, it } from "vitest";
import type { ConnectorConfig } from "../connectors";
import {
	createPairEngine,
	encodeConfirm,
	encodeConnections,
	newPairKeyPair,
	newPairSecret,
	type PairBinding,
	PairChannel,
	type PairCode,
	type PairEngineDeps,
	PairRefusedError,
	randomCodeText,
	toBase64Url,
} from "../pairing";

const CODE: PairCode = { sid: "ABCDEFGH", secret: "JKLMNPQRSTUVWXYZ" };
const KEY_A = {
	x: "Wu2h59oP1HXIwp7C54IrAsW9spJBLvieFGLKb_4n99M",
	y: "bRC9zfQ2Qus_jy3dKBSRLvMRI731Wdu36RuEvEnTz84",
	d: "35EpMeN-MATs4YEKpNTFtZBJed6wwGkvPVbHdT1lW9M",
};
const KEY_B = {
	x: "Tnf6R_2ykzrqLS_NUEubF56vkV8tnDTRwLx6DSvaX3U",
	y: "z6XAXSRRkKKS2bBYjEqMPOEToq7VFjeQecBdOE6fvSs",
	d: "Rk6kJRPqLAucZwOKbGVzoxgJ1nYOVkmkkPPpoEE4V0Q",
};

async function fixedKey(jwk: typeof KEY_A) {
	const privateKey = await crypto.subtle.importKey(
		"jwk",
		{ kty: "EC", crv: "P-256", ...jwk },
		{ name: "ECDH", namedCurve: "P-256" },
		false,
		["deriveBits"],
	);
	const publicKey = await crypto.subtle.importKey(
		"jwk",
		{ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
		{ name: "ECDH", namedCurve: "P-256" },
		true,
		[],
	);
	const raw = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
	return { privateKey, publicKey: toBase64Url(raw) };
}

describe("pairing derivation vector", () => {
	it("derives the same keys and check word for two devices of one account as before", async () => {
		const a = await fixedKey(KEY_A);
		const b = await fixedKey(KEY_B);
		const keys = { initiatorKey: a.publicKey, responderKey: b.publicKey };
		const initiator = await PairChannel.derive({
			role: "initiator",
			code: CODE,
			privateKey: a.privateKey,
			...keys,
		});
		const responder = await PairChannel.derive({
			role: "responder",
			code: CODE,
			privateKey: b.privateKey,
			...keys,
		});
		const responderProof = await responder.ownProof();
		expect(await initiator.checkPeerProof(responderProof)).toBe(true);
		const initiatorProof = await initiator.ownProof();
		expect(await responder.checkPeerProof(initiatorProof)).toBe(true);
		const sealed = await initiator.seal("vector", false);
		expect({ checkWord: initiator.checkWord, responderProof, initiatorProof, sealed }).toEqual({
			checkWord: "crayon lizard",
			initiatorProof: "eYagupAnLb4LPv5BhL36OSdUjKtzu-2DaiL3tEn5JEU",
			responderProof: "vah-cJAaF7RN0OuHRMpF_deFNsjy0G-xF8mYgGyvDBA",
			sealed: '{"c":1,"f":false,"d":"UO6o3wDZnI9RMh_UT4ou_G5DsWwWlQ"}',
		});
	});
});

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
const ITEMS = [{ id: "a1b2c3d4e5f60001", label: "Comics" }];
const BINDING: PairBinding = {
	scope: "account",
	initiator: { userId: "user-jan", handle: "jan" },
	responder: { userId: "user-mia", handle: "mia" },
};

function engineWith(held: Record<string, ConnectorConfig> = {}) {
	const saved: string[] = [];
	const deps: PairEngineDeps = {
		loadConfig: async (id) => held[id] ?? null,
		saveConfig: async (id) => {
			saved.push(id);
		},
	};
	return { engine: createPairEngine(deps), saved };
}

/** Two accounts up to the proofs, each side bound to what the relay told it. */
async function accountPair(seen: { initiator: PairBinding; responder: PairBinding }) {
	const sender = engineWith({ a1b2c3d4e5f60001: s3 });
	// The joiner holds the connection too, so only the scope stops it sending.
	const receiver = engineWith({ a1b2c3d4e5f60001: s3 });
	const a = sender.engine;
	const b = receiver.engine;
	const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
	const init = await a.createInitiator({ scope: "account" });
	const resp = await b.createResponder({
		code,
		commitment: init.commitment,
		binding: seen.responder,
	});
	const revealed = await a.revealKey(init.handle, {
		code,
		key: resp.key,
		binding: seen.initiator,
	});
	const proved = await b.acceptReveal(resp.handle, revealed);
	const accepted = await a.acceptProof(init.handle, proved.proof);
	return { a, b, ha: init.handle, hb: resp.handle, accepted, receiver };
}

async function confirmed(seen = { initiator: BINDING, responder: BINDING }) {
	const p = await accountPair(seen);
	if (!p.accepted.ok) throw new Error("not accepted");
	expect(await p.b.verifyInitiator(p.hb, p.accepted.proof)).toBe(true);
	await p.b.open(p.hb, await p.a.sealConfirm(p.ha));
	await p.a.open(p.ha, await p.b.sealConfirm(p.hb));
	return p;
}

describe("pairing between two accounts", () => {
	it("sends from the account that showed the code to the one that joined", async () => {
		const p = await confirmed();
		const blob = await p.a.sealConnections(p.ha, { items: ITEMS, device: "Desktop" });
		if (!blob) throw new Error("no blob");
		const opened = await p.b.open(p.hb, blob);
		expect(opened).toMatchObject({ kind: "connections", items: [{ ok: true }] });
		await p.b.saveReceived(p.hb, "a1b2c3d4e5f60001", {
			plainHttpConfirmed: false,
			remember: true,
			saveAs: "0123456789abcdef",
		});
		expect(p.receiver.saved).toEqual(["0123456789abcdef"]);
	});

	it.each([
		["the joiner's account id", { responder: { ...BINDING.responder, userId: "user-eve" } }],
		["the joiner's handle", { responder: { ...BINDING.responder, handle: "eve" } }],
		["the sharer's account id", { initiator: { ...BINDING.initiator, userId: "user-eve" } }],
		["the sharer's handle", { initiator: { ...BINDING.initiator, handle: "eve" } }],
	])("fails the proofs when the sides were told different %s", async (_what, change) => {
		const p = await accountPair({ initiator: BINDING, responder: { ...BINDING, ...change } });
		expect(p.accepted).toEqual({ ok: false });
		await expect(p.a.sealConfirm(p.ha)).rejects.toBeInstanceOf(PairRefusedError);
		await expect(
			p.a.sealConnections(p.ha, { items: ITEMS, device: "Desktop" }),
		).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("fails the proofs when only one side pairs as an account pairing", async () => {
		const a = engineWith({ a1b2c3d4e5f60001: s3 }).engine;
		const b = engineWith().engine;
		const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
		const init = await a.createInitiator({ scope: "account" });
		const resp = await b.createResponder({ code, commitment: init.commitment });
		const revealed = await a.revealKey(init.handle, { code, key: resp.key, binding: BINDING });
		const proved = await b.acceptReveal(resp.handle, revealed);
		expect(await a.acceptProof(init.handle, proved.proof)).toEqual({ ok: false });
	});

	it("refuses an account pairing without both accounts, and one account's pairing with them", async () => {
		const a = engineWith().engine;
		const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
		const peer = await newPairKeyPair();
		const account = await a.createInitiator({ scope: "account" });
		await expect(a.revealKey(account.handle, { code, key: peer.publicKey })).rejects.toBeInstanceOf(
			PairRefusedError,
		);
		const own = await a.createInitiator();
		await expect(
			a.revealKey(own.handle, { code, key: peer.publicKey, binding: BINDING }),
		).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("refuses to send connections from the joining account", async () => {
		const p = await confirmed();
		await expect(
			p.b.sealConnections(p.hb, { items: ITEMS, device: "Phone" }),
		).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("refuses connections arriving at the account that showed the code", async () => {
		const sender = engineWith();
		const a = sender.engine;
		const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
		const init = await a.createInitiator({ scope: "account" });
		const peerKeys = await newPairKeyPair();
		const revealed = await a.revealKey(init.handle, {
			code,
			key: peerKeys.publicKey,
			binding: BINDING,
		});
		// A joiner that skips its own guard, driven straight through the channel.
		const peer = await PairChannel.derive({
			role: "responder",
			code,
			privateKey: peerKeys.privateKey,
			initiatorKey: revealed,
			responderKey: peerKeys.publicKey,
			binding: BINDING,
		});
		const accepted = await a.acceptProof(init.handle, await peer.ownProof());
		if (!accepted.ok) throw new Error("not accepted");
		expect(await peer.checkPeerProof(accepted.proof)).toBe(true);
		await peer.open(await a.sealConfirm(init.handle));
		expect(await a.open(init.handle, await peer.seal(encodeConfirm(), false))).toEqual({
			kind: "confirm",
		});
		const connections = encodeConnections("Phone", [
			{ id: "a1b2c3d4e5f60001", kind: "s3", label: "Books", access: "own-key", config: s3 },
		]);
		await expect(a.open(init.handle, await peer.seal(connections, true))).rejects.toBeInstanceOf(
			PairRefusedError,
		);
		expect(sender.saved).toEqual([]);
	});
});
