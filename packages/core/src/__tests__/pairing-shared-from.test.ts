import { describe, expect, it, vi } from "vitest";
import type { ConnectorConfig } from "../connectors";
import {
	createPairEngine,
	decodePairMessage,
	encodeConfirm,
	newPairKeyPair,
	newPairSecret,
	type PairBinding,
	PairChannel,
	type PairCode,
	PairRefusedError,
	type PairScope,
	pairKeyCommitment,
	randomCodeText,
} from "../pairing";

const ID = "a1b2c3d4e5f60001";
const s3: ConnectorConfig = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "eu-central",
	bucket: "comics",
	prefix: "",
	pathStyle: true,
	accessKeyId: "AKIASTOREDOWNKEY",
	secretAccessKey: "stored-own-secret-access-key",
	plainHttpConfirmed: false,
};
const BINDING: PairBinding = {
	scope: "account",
	initiator: { userId: "user-jan", handle: "jan" },
	responder: { userId: "user-mia", handle: "mia" },
};
const FORGED = { userId: "user-eve", connectorId: "eeeeeeeeeeeeeeee", name: "Eve" };

function connectionsText(extra: Record<string, unknown> = {}) {
	return JSON.stringify({
		t: "connections",
		device: "Desktop",
		connections: [{ id: ID, kind: "s3", label: "Comics", access: "own-key", config: s3, ...extra }],
	});
}

/** The receiver as an engine, the sender as a bare channel, so the test writes the plaintext. */
async function receiverWithPeer(scope: PairScope) {
	const saveConfig = vi.fn(async () => {});
	const engine = createPairEngine({ loadConfig: async () => null, saveConfig });
	const binding = scope === "account" ? BINDING : undefined;
	const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
	const senderKeys = await newPairKeyPair();
	const responder = await engine.createResponder({
		code,
		commitment: await pairKeyCommitment(senderKeys.publicKey),
		binding,
	});
	const sender = await PairChannel.derive({
		role: "initiator",
		code,
		privateKey: senderKeys.privateKey,
		initiatorKey: senderKeys.publicKey,
		responderKey: responder.key,
		binding,
	});
	const { proof } = await engine.acceptReveal(responder.handle, senderKeys.publicKey);
	expect(await sender.checkPeerProof(proof)).toBe(true);
	expect(await engine.verifyInitiator(responder.handle, await sender.ownProof())).toBe(true);
	await sender.open(await engine.sealConfirm(responder.handle));
	await engine.open(responder.handle, await sender.seal(encodeConfirm(), false));
	const receive = async (text: string) => {
		const opened = await engine.open(responder.handle, await sender.seal(text, true));
		if (opened.kind !== "connections") throw new Error("expected connections");
		return opened;
	};
	return { engine, handle: responder.handle, receive, saveConfig };
}

describe("who shared a received connection (LESE-368.4)", () => {
	it("from another account: the sender bound into the pairing, whatever the payload says", async () => {
		const r = await receiverWithPeer("account");
		const opened = await r.receive(connectionsText({ sharedFrom: FORGED }));
		expect(opened.items).toMatchObject([
			{
				ok: true,
				connection: {
					id: ID,
					scope: "account",
					sharedFrom: { userId: "user-jan", connectorId: ID, name: null },
				},
			},
		]);
	});

	it("from her own device: the mark it sent, or none", async () => {
		const marked = await receiverWithPeer("self");
		expect((await marked.receive(connectionsText({ sharedFrom: FORGED }))).items).toMatchObject([
			{ ok: true, connection: { scope: "self", sharedFrom: FORGED } },
		]);
		const plain = await receiverWithPeer("self");
		expect((await plain.receive(connectionsText())).items).toMatchObject([
			{ ok: true, connection: { scope: "self", sharedFrom: null } },
		]);
	});

	it("refuses a connection whose mark is malformed", () => {
		const message = decodePairMessage(
			connectionsText({ sharedFrom: { userId: "user\njan", connectorId: ID, name: "x" } }),
			true,
		);
		expect(message).toMatchObject({
			items: [{ ok: false, problem: "Who shared it is not valid" }],
		});
	});

	it("keeps the sender's name plain and short", () => {
		const message = decodePairMessage(
			connectionsText({
				sharedFrom: { userId: "user-jan", connectorId: ID, name: `Jan\u0007 ${"x".repeat(80)}` },
			}),
			true,
		);
		if (message.t !== "connections" || !message.items[0]?.ok) throw new Error("expected one");
		const name = message.items[0].connection.sharedFrom?.name ?? "";
		expect(name.startsWith("Jan x")).toBe(true);
		expect(name).toHaveLength(60);
	});

	it("saves keys under the receiver's own id only between two accounts", async () => {
		const account = await receiverWithPeer("account");
		await account.receive(connectionsText());
		await account.engine.saveReceived(account.handle, ID, {
			plainHttpConfirmed: false,
			remember: false,
			saveAs: "0123456789abcdef",
		});
		expect(account.saveConfig).toHaveBeenCalledWith("0123456789abcdef", expect.anything(), {
			remember: false,
			shared: true,
		});

		const bad = await receiverWithPeer("account");
		await bad.receive(connectionsText());
		await expect(
			bad.engine.saveReceived(bad.handle, ID, {
				plainHttpConfirmed: false,
				remember: false,
				saveAs: "../other",
			}),
		).rejects.toBeInstanceOf(PairRefusedError);

		for (const saveAs of [undefined, ID]) {
			const missing = await receiverWithPeer("account");
			await missing.receive(connectionsText());
			await expect(
				missing.engine.saveReceived(missing.handle, ID, {
					plainHttpConfirmed: false,
					remember: false,
					saveAs,
				}),
			).rejects.toBeInstanceOf(PairRefusedError);
			expect(missing.saveConfig).not.toHaveBeenCalled();
		}

		const self = await receiverWithPeer("self");
		await self.receive(connectionsText());
		await expect(
			self.engine.saveReceived(self.handle, ID, {
				plainHttpConfirmed: false,
				remember: false,
				saveAs: "0123456789abcdef",
			}),
		).rejects.toBeInstanceOf(PairRefusedError);
		expect(self.saveConfig).not.toHaveBeenCalled();
	});
});

describe("sending a received connection on", () => {
	async function confirmedSender(scope: PairScope) {
		const engine = createPairEngine({
			loadConfig: async (id) => (id === ID ? s3 : null),
			saveConfig: async () => {},
		});
		const binding = scope === "account" ? BINDING : undefined;
		const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
		const init = await engine.createInitiator({ scope });
		const peerKeys = await newPairKeyPair();
		const revealed = await engine.revealKey(init.handle, {
			code,
			key: peerKeys.publicKey,
			binding,
		});
		const peer = await PairChannel.derive({
			role: "responder",
			code,
			privateKey: peerKeys.privateKey,
			initiatorKey: revealed,
			responderKey: peerKeys.publicKey,
			binding,
		});
		const accepted = await engine.acceptProof(init.handle, await peer.ownProof());
		if (!accepted.ok) throw new Error("not accepted");
		expect(await peer.checkPeerProof(accepted.proof)).toBe(true);
		await peer.open(await engine.sealConfirm(init.handle));
		await engine.open(init.handle, await peer.seal(encodeConfirm(), false));
		return { engine, handle: init.handle, peer };
	}
	const mark = { userId: "user-mara", connectorId: "0123456789abcdef", name: "Mara" };

	it("carries the mark to her own device", async () => {
		const s = await confirmedSender("self");
		const blob = await s.engine.sealConnections(s.handle, {
			items: [{ id: ID, label: "Comics", sharedFrom: mark }],
			device: "Desktop",
		});
		if (!blob) throw new Error("no blob");
		const { plaintext, final } = await s.peer.open(blob);
		expect(decodePairMessage(plaintext, final)).toMatchObject({
			items: [{ ok: true, connection: { sharedFrom: mark } }],
		});
	});

	it("never to another account", async () => {
		const s = await confirmedSender("account");
		await expect(
			s.engine.sealConnections(s.handle, {
				items: [{ id: ID, label: "Comics", sharedFrom: mark }],
				device: "Desktop",
			}),
		).rejects.toThrow("only its owner can share it");
	});
});
