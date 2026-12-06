import { describe, expect, it, vi } from "vitest";
import type { ConnectorConfig } from "../connectors";
import {
	checkPairCredentials,
	createPairEngine,
	decodePairMessage,
	encodeConfirm,
	newPairKeyPair,
	newPairSecret,
	type PairBinding,
	PairChannel,
	type PairCode,
	type PairCredentials,
	type PairEngineDeps,
	PairOwnKeyError,
	PairRefusedError,
	pairOwnKeyRefused,
	randomCodeText,
	scrubPairLabel,
} from "../pairing";

const ID = "a1b2c3d4e5f60001";
const OPDS_ID = "a1b2c3d4e5f60002";
const s3: ConnectorConfig = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "eu-central",
	bucket: "comics",
	prefix: "marvel/",
	pathStyle: true,
	accessKeyId: "AKIASTOREDOWNKEY",
	secretAccessKey: "stored-own-secret-access-key",
	plainHttpConfirmed: false,
};
const opds: ConnectorConfig = {
	kind: "opds",
	catalogUrl: "https://kavita.example.com/opds",
	username: "jan-reader",
	password: "stored-own-password",
	plainHttpConfirmed: false,
};
const OTHER = { accessKeyId: "AKIAREADONLYMIA", secretAccessKey: "read-only-secret-for-mia" };
const BINDING: PairBinding = {
	scope: "account",
	initiator: { userId: "user-jan", handle: "jan" },
	responder: { userId: "user-mia", handle: "mia" },
};

function engineWith(deps: Partial<PairEngineDeps> = {}) {
	const confirmSend = vi.fn(async () => true);
	const engine = createPairEngine({
		loadConfig: async (id) => ({ [ID]: s3, [OPDS_ID]: opds })[id] ?? null,
		saveConfig: async () => {},
		confirmSend,
		...deps,
	});
	return { engine, confirmSend };
}

/** The sender as an engine, the receiver as a bare channel, so the test reads the plaintext. */
async function confirmedWithPeer(
	scope: "account" | "self" = "account",
	{ engine: a, confirmSend } = engineWith(),
) {
	const binding = scope === "account" ? BINDING : undefined;
	const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
	const init = await a.createInitiator({ scope });
	const peerKeys = await newPairKeyPair();
	const revealed = await a.revealKey(init.handle, { code, key: peerKeys.publicKey, binding });
	const peer = await PairChannel.derive({
		role: "responder",
		code,
		privateKey: peerKeys.privateKey,
		initiatorKey: revealed,
		responderKey: peerKeys.publicKey,
		binding,
	});
	const accepted = await a.acceptProof(init.handle, await peer.ownProof());
	if (!accepted.ok) throw new Error("not accepted");
	expect(await peer.checkPeerProof(accepted.proof)).toBe(true);
	await peer.open(await a.sealConfirm(init.handle));
	await a.open(init.handle, await peer.seal(encodeConfirm(), false));
	return { a, handle: init.handle, peer, confirmSend };
}

describe("sending a connection with a different key (LESE-368)", () => {
	it("sends endpoint, bucket and folder with the typed key, and nothing of the stored key", async () => {
		const p = await confirmedWithPeer();
		const blob = await p.a.sealConnections(p.handle, {
			items: [
				{
					id: ID,
					label: `Comics ${s3.secretAccessKey} ${s3.accessKeyId} ${OTHER.secretAccessKey}`,
				},
			],
			device: "Desktop",
			credentials: { [ID]: OTHER },
		});
		if (!blob) throw new Error("no blob");
		const { plaintext, final } = await p.peer.open(blob);
		expect(plaintext.split(OTHER.secretAccessKey)).toHaveLength(2);
		expect(plaintext).not.toContain(s3.accessKeyId);
		expect(plaintext).not.toContain(s3.secretAccessKey);
		const message = decodePairMessage(plaintext, final);
		expect(message).toMatchObject({
			t: "connections",
			items: [
				{
					ok: true,
					connection: {
						label: "Comics",
						access: "other-key",
						config: { ...s3, ...OTHER },
					},
				},
			],
		});
	});

	it("marks a connection sent with the stored key as the sender's own", async () => {
		const p = await confirmedWithPeer();
		const blob = await p.a.sealConnections(p.handle, {
			items: [
				{ id: ID, label: "Comics" },
				{ id: OPDS_ID, label: `Kavita ${opds.username}` },
			],
			device: "Desktop",
			credentials: { [OPDS_ID]: { username: "mia", password: "her-own-password" } },
		});
		if (!blob) throw new Error("no blob");
		const { plaintext, final } = await p.peer.open(blob);
		expect(plaintext).not.toContain(opds.password);
		expect(plaintext).not.toContain(opds.username);
		const message = decodePairMessage(plaintext, final);
		if (message.t !== "connections") throw new Error("expected connections");
		expect(message.items).toMatchObject([
			{ connection: { access: "own-key", config: s3 } },
			{
				connection: {
					access: "other-key",
					config: { ...opds, username: "mia", password: "her-own-password" },
				},
			},
		]);
	});

	it("names the bound recipient and each connection's key in the send confirmation", async () => {
		const p = await confirmedWithPeer();
		await p.a.sealConnections(p.handle, {
			items: [
				{ id: ID, label: "Comics" },
				{ id: OPDS_ID, label: "Kavita" },
			],
			device: "Desktop",
			credentials: { [ID]: OTHER },
		});
		expect(p.confirmSend).toHaveBeenCalledWith({
			checkWord: expect.any(String),
			recipient: "mia",
			connections: [
				{ label: "Comics (s3.example.com)", access: "other-key", keyEnd: "YMIA" },
				{ label: "Kavita (kavita.example.com)", access: "own-key", keyEnd: null },
			],
		});
	});

	it.each([
		["the other kind's credentials", { username: "mia", password: "her-password" }],
		["an empty key id", { accessKeyId: "  ", secretAccessKey: "another-secret" }],
	])("refuses %s, sends nothing and ends the pairing", async (_what, credentials) => {
		const p = await confirmedWithPeer();
		const send = () =>
			p.a.sealConnections(p.handle, {
				items: [{ id: ID, label: "Comics" }],
				device: "Desktop",
				credentials: { [ID]: credentials as typeof OTHER },
			});
		await expect(send()).rejects.toThrow("does not fit");
		await expect(send()).rejects.toBeInstanceOf(PairRefusedError);
		expect(p.confirmSend).not.toHaveBeenCalled();
	});

	it.each([
		["the stored secret", ID, { accessKeyId: "AKIAOTHERKEY", secretAccessKey: s3.secretAccessKey }],
		["the stored key id", ID, { accessKeyId: s3.accessKeyId, secretAccessKey: "another-secret" }],
		["the stored key id padded", ID, { accessKeyId: ` ${s3.accessKeyId} `, secretAccessKey: "x2" }],
		["the stored catalog password", OPDS_ID, { username: "mia", password: opds.password }],
		["the stored catalog login", OPDS_ID, { username: opds.username, password: opds.password }],
	])("refuses %s as the own key and keeps the pairing for another key", async (_what, id, credentials) => {
		const p = await confirmedWithPeer();
		const send = (typed: PairCredentials) =>
			p.a.sealConnections(p.handle, {
				items: [{ id, label: "Comics" }],
				device: "Desktop",
				credentials: { [id]: typed },
			});
		const refused = await send(credentials).catch((err: unknown) => err);
		expect(refused).toBeInstanceOf(PairOwnKeyError);
		expect(pairOwnKeyRefused(refused)).toEqual([id]);
		expect(p.confirmSend).not.toHaveBeenCalled();
		const other = id === ID ? OTHER : { username: "mia", password: "her-own-password" };
		expect(await send(other)).toEqual(expect.any(String));
	});

	it("ends the pairing after a few own-key refusals, so they cannot probe the stored key", async () => {
		const p = await confirmedWithPeer();
		const send = (secretAccessKey: string) =>
			p.a.sealConnections(p.handle, {
				items: [{ id: ID, label: "Comics" }],
				device: "Desktop",
				credentials: { [ID]: { accessKeyId: s3.accessKeyId, secretAccessKey } },
			});
		for (const guess of ["one", "two"]) {
			await expect(send(guess)).rejects.toBeInstanceOf(PairOwnKeyError);
		}
		await expect(send("three")).rejects.toBeInstanceOf(PairRefusedError);
		await expect(send("four")).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("names every connection sent with its own key, not only the first", async () => {
		const p = await confirmedWithPeer();
		const refused = await p.a
			.sealConnections(p.handle, {
				items: [
					{ id: ID, label: "Comics" },
					{ id: OPDS_ID, label: "Kavita" },
				],
				device: "Desktop",
				credentials: {
					[ID]: { accessKeyId: s3.accessKeyId, secretAccessKey: "x" },
					[OPDS_ID]: { username: "mia", password: opds.password },
				},
			})
			.catch((err: unknown) => err);
		expect(pairOwnKeyRefused(refused)).toEqual([ID, OPDS_ID]);
	});

	it("answers an own key before a key that does not fit, so the field error shows", async () => {
		const p = await confirmedWithPeer();
		const refused = await p.a
			.sealConnections(p.handle, {
				items: [
					{ id: OPDS_ID, label: "Kavita" },
					{ id: ID, label: "Comics" },
				],
				device: "Desktop",
				credentials: {
					[OPDS_ID]: { accessKeyId: "AKIAOTHER", secretAccessKey: "other" },
					[ID]: { accessKeyId: s3.accessKeyId, secretAccessKey: "x" },
				},
			})
			.catch((err: unknown) => err);
		expect(pairOwnKeyRefused(refused)).toEqual([ID]);
	});

	it("limits typed-key sends per connection across pairings, wrong guesses included", async () => {
		let now = 1_000_000;
		// The user declines each send dialog, so wrong guesses never end a pairing on their own.
		const shared = engineWith({ now: () => now, confirmSend: async () => false });
		const send = async (id: string, credentials: PairCredentials) => {
			const p = await confirmedWithPeer("account", shared);
			const result = await p.a
				.sealConnections(p.handle, {
					items: [{ id, label: "Comics" }],
					device: "Desktop",
					credentials: { [id]: credentials },
				})
				.catch((err: unknown) => err);
			p.a.close(p.handle);
			return result;
		};
		const guess = (secretAccessKey: string) =>
			send(ID, { accessKeyId: "AKIAGUESSER", secretAccessKey });
		for (let i = 0; i < 6; i++) expect(await guess(`wrong-${i}`)).toBeNull();
		// Spent before the keys are compared: the right secret is refused like any other key.
		expect(await guess(s3.secretAccessKey)).toBeInstanceOf(PairRefusedError);
		expect(await send(ID, OTHER)).toBeInstanceOf(PairRefusedError);
		expect(await send(OPDS_ID, { username: "mia", password: opds.password })).toBeInstanceOf(
			PairOwnKeyError,
		);
		now += 60 * 60_000;
		expect(await guess(s3.secretAccessKey)).toBeInstanceOf(PairOwnKeyError);
	});

	it("tells an own key before the code, from the same budget as sending (LESE-377)", async () => {
		let now = 1_000_000;
		const shared = engineWith({ now: () => now, confirmSend: async () => false });
		const { engine } = shared;
		expect(await engine.checkOwnKey(ID, { ...OTHER, secretAccessKey: s3.secretAccessKey })).toBe(
			true,
		);
		expect(await engine.checkOwnKey(ID, OTHER)).toBe(false);
		expect(await engine.checkOwnKey(OPDS_ID, { username: "mia", password: opds.password })).toBe(
			true,
		);
		expect(await engine.checkOwnKey("ffffffffffffffff", OTHER)).toBe(false);
		// Asking the same key again, and sending it after, spends nothing more.
		expect(await engine.checkOwnKey(ID, OTHER)).toBe(false);
		const send = async () => {
			const p = await confirmedWithPeer("account", shared);
			const result = await p.a.sealConnections(p.handle, {
				items: [{ id: ID, label: "Comics" }],
				device: "Desktop",
				credentials: { [ID]: OTHER },
			});
			p.a.close(p.handle);
			return result;
		};
		for (let i = 0; i < 6; i++) expect(await send()).toBeNull();
		// The own key asked first spent nothing; only OTHER did.
		for (let i = 0; i < 5; i++) {
			expect(await engine.checkOwnKey(ID, { ...OTHER, secretAccessKey: `guess-${i}` })).toBe(false);
		}
		await expect(
			engine.checkOwnKey(ID, { ...OTHER, secretAccessKey: "guess-5" }),
		).rejects.toBeInstanceOf(PairRefusedError);
		now += 60 * 60_000;
		expect(await engine.checkOwnKey(ID, { ...OTHER, secretAccessKey: s3.secretAccessKey })).toBe(
			true,
		);
	});

	it("spends no send on an own key, only on a wrong guess (LESE-378)", async () => {
		const { engine } = engineWith({ now: () => 1_000_000 });
		const own = { ...OTHER, secretAccessKey: s3.secretAccessKey };
		for (let i = 0; i < 10; i++) expect(await engine.checkOwnKey(ID, own)).toBe(true);
		for (let i = 0; i < 6; i++) {
			expect(await engine.checkOwnKey(ID, { ...OTHER, secretAccessKey: `wrong-${i}` })).toBe(false);
		}
		// Spent before the keys are compared: the own key is refused like any other then.
		await expect(engine.checkOwnKey(ID, own)).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("remembers a checked key only as a keyed digest, never its text (LESE-378)", async () => {
		const sign = vi.spyOn(crypto.subtle, "sign");
		try {
			const { engine } = engineWith({ now: () => 1_000_000 });
			expect(await engine.checkOwnKey(ID, OTHER)).toBe(false);
			expect(sign).toHaveBeenCalledWith("HMAC", expect.anything(), expect.any(Uint8Array));
		} finally {
			sign.mockRestore();
		}
	});

	it("reads the own-key refusal from a message that crossed IPC", () => {
		const err = new Error(`Error invoking remote method 'pair': Error: E_PAIR_OWN_KEY ${ID}`);
		expect(pairOwnKeyRefused(err)).toEqual([ID]);
		expect(pairOwnKeyRefused(new Error(`E_PAIR_OWN_KEY ${ID},${OPDS_ID}`))).toEqual([ID, OPDS_ID]);
		expect(pairOwnKeyRefused(new Error("E_PAIR_REFUSED"))).toBeNull();
		expect(pairOwnKeyRefused("E_PAIR_OWN_KEY a1b2")).toBeNull();
	});

	it("refuses a key for a connection that is not sent, and any key between own devices", async () => {
		const p = await confirmedWithPeer();
		await expect(
			p.a.sealConnections(p.handle, {
				items: [{ id: ID, label: "Comics" }],
				device: "Desktop",
				credentials: { [OPDS_ID]: { username: "mia", password: "x" } },
			}),
		).rejects.toBeInstanceOf(PairRefusedError);
		const own = await confirmedWithPeer("self");
		await expect(
			own.a.sealConnections(own.handle, {
				items: [{ id: ID, label: "Comics" }],
				device: "Desktop",
				credentials: { [ID]: OTHER },
			}),
		).rejects.toBeInstanceOf(PairRefusedError);
		expect(own.confirmSend).not.toHaveBeenCalled();
	});

	it("ends the pairing on any refusal before the confirm, so one pairing gives one guess", async () => {
		const p = await confirmedWithPeer();
		const send = () =>
			p.a.sealConnections(p.handle, {
				items: [
					{ id: ID, label: "Comics" },
					{ id: "a1b2c3d4e5f6ffff", label: "Gone" },
				],
				device: "Desktop",
				credentials: { [ID]: OTHER },
			});
		await expect(send()).rejects.toThrow("not connected");
		await expect(send()).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("refuses a second send while one waits for its confirmation", async () => {
		let answer: (yes: boolean) => void = () => {};
		const p = await confirmedWithPeer();
		p.confirmSend.mockImplementationOnce(() => new Promise<boolean>((done) => (answer = done)));
		const send = () =>
			p.a.sealConnections(p.handle, {
				items: [{ id: ID, label: "Comics" }],
				device: "Desktop",
				credentials: { [ID]: OTHER },
			});
		const first = send();
		await vi.waitFor(() => expect(p.confirmSend).toHaveBeenCalledOnce());
		await expect(send()).rejects.toBeInstanceOf(PairRefusedError);
		answer(false);
		expect(await first).toBeNull();
	});

	it("scrubs the credentials of every config it is given from a label", () => {
		const checked = checkPairCredentials(s3, OTHER);
		if (!checked.ok) throw new Error("no config");
		const sent = checked.config;
		const label = `a ${s3.secretAccessKey} b ${OTHER.secretAccessKey} c ${s3.accessKeyId}`;
		expect(scrubPairLabel(label, [s3, sent], "s3.example.com")).toBe("a  b  c");
	});
});

describe("receiving from a sender before LESE-368", () => {
	it.each([undefined, "someone-else"])("reads access %s as the sender's own key", (access) => {
		const text = JSON.stringify({
			t: "connections",
			device: "Old phone",
			connections: [{ id: ID, kind: "s3", label: "Comics", config: s3, access }],
		});
		expect(decodePairMessage(text, true)).toMatchObject({
			t: "connections",
			items: [{ ok: true, connection: { access: "own-key" } }],
		});
	});
});

describe("testing a different key", () => {
	it("tests the stored connection with the typed key and answers only ok and a text", async () => {
		const testConfig = vi.fn(async () => ({
			ok: true as const,
			detail: "This key can list comics/marvel/",
		}));
		const { engine } = engineWith({ testConfig });
		expect(await engine.testWith(ID, OTHER)).toEqual({
			ok: true,
			detail: "This key can list comics/marvel/",
		});
		expect(testConfig).toHaveBeenCalledWith({ ...s3, ...OTHER });
	});

	it("answers the stored secret like any other key, so the answer cannot reveal it", async () => {
		const testConfig = vi.fn(async () => ({
			ok: false as const,
			part: "credentials" as const,
			detail: "The name or password is wrong",
		}));
		const { engine } = engineWith({ testConfig });
		const own = { username: "mia", password: opds.password };
		expect(await engine.testWith(OPDS_ID, own)).toEqual(
			await engine.testWith(OPDS_ID, { username: "mia", password: "a-guess" }),
		);
		expect(testConfig).toHaveBeenCalledTimes(2);
	});

	it("answers without a request for an unknown connection or a key that does not fit", async () => {
		const testConfig = vi.fn(async () => ({ ok: true as const, detail: "" }));
		const { engine } = engineWith({ testConfig });
		expect(await engine.testWith("a1b2c3d4e5f6ffff", OTHER)).toMatchObject({ ok: false });
		expect(await engine.testWith(ID, { username: "mia", password: "x" })).toMatchObject({
			ok: false,
			part: "credentials",
		});
		expect(testConfig).not.toHaveBeenCalled();
	});

	it("is refused where no test runs inside the engine", async () => {
		const { engine } = engineWith();
		await expect(engine.testWith(ID, OTHER)).rejects.toBeInstanceOf(PairRefusedError);
	});
});
