import { describe, expect, it } from "vitest";
import {
	decodePairMessage,
	encodeConfirm,
	encodeConnections,
	formatPairCode,
	newPairKeyPair,
	newPairSecret,
	PAIR_CHECK_WORDS,
	PAIR_MAX_CONNECTIONS,
	PAIR_SECRET_LENGTH,
	PairChannel,
	type PairCode,
	PairRefusedError,
	pairLink,
	parsePairFragment,
	parsePairInput,
	parsePairLink,
	randomCodeText,
} from "../pairing";

const s3 = {
	kind: "s3" as const,
	endpoint: "https://s3.example.com",
	region: "auto",
	bucket: "books",
	prefix: "",
	pathStyle: true,
	accessKeyId: "AKIAEXAMPLEKEY",
	secretAccessKey: "very-secret-access-key",
	plainHttpConfirmed: true,
};

async function handshake(options: { responderSecret?: string; swapKey?: boolean } = {}) {
	const code: PairCode = { sid: randomCodeText(8), secret: newPairSecret() };
	const a = await newPairKeyPair();
	const b = await newPairKeyPair();
	const server = await newPairKeyPair();
	const initiatorKey = a.publicKey;
	const responder = await PairChannel.derive({
		role: "responder",
		code: { sid: code.sid, secret: options.responderSecret ?? code.secret },
		privateKey: b.privateKey,
		initiatorKey: options.swapKey ? server.publicKey : initiatorKey,
		responderKey: b.publicKey,
	});
	const initiator = await PairChannel.derive({
		role: "initiator",
		code,
		privateKey: a.privateKey,
		initiatorKey,
		responderKey: b.publicKey,
	});
	return { initiator, responder };
}

async function paired() {
	const { initiator, responder } = await handshake();
	expect(await initiator.checkPeerProof(await responder.ownProof())).toBe(true);
	expect(await responder.checkPeerProof(await initiator.ownProof())).toBe(true);
	return { initiator, responder };
}

describe("pair code", () => {
	it("carries 80 bits of secret in the link and the typed code", () => {
		const code = { sid: "ABCDEFGH", secret: "JKLMNPQRSTUVWXYZ" };
		expect(PAIR_SECRET_LENGTH * Math.log2(32)).toBeGreaterThanOrEqual(80);
		expect(pairLink(code)).toBe("https://lesefluss.app/pair#ABCDEFGH.JKLMNPQRSTUVWXYZ");
		expect(formatPairCode(code)).toBe("ABCD-EFGH-JKLM-NPQR-STUV-WXYZ");
		expect(parsePairInput(" abcd efgh-jklm npqr stuv wxyz ")).toEqual(code);
		expect(parsePairInput(pairLink(code))).toEqual(code);
		expect(parsePairFragment("#ABCDEFGH.JKLMNPQRSTUVWXYZ")).toEqual(code);
	});

	it("refuses short codes, other letters, other origins and paths", () => {
		expect(parsePairInput("ABCD-EFGH-JKLM-NPQR-STUV-WXY")).toBeNull();
		expect(parsePairInput("ABCD-EFGH-JKLM-NPQR-STUV-WXY0")).toBeNull();
		expect(
			parsePairLink("https://lesefluss.app.evil.com/pair#ABCDEFGH.JKLMNPQRSTUVWXYZ"),
		).toBeNull();
		expect(parsePairLink("https://lesefluss.app/pairx#ABCDEFGH.JKLMNPQRSTUVWXYZ")).toBeNull();
		expect(parsePairLink("http://lesefluss.app/pair#ABCDEFGH.JKLMNPQRSTUVWXYZ")).toBeNull();
		expect(parsePairLink("https://lesefluss.app/pair?x=1#ABCDEFGH.JKLMNPQRSTUVWXYZ")).toBeNull();
		expect(parsePairFragment("ABCDEFGH.JKLMNPQRSTUVWXYZ.X")).toBeNull();
	});

	it("links to the origin it is given and parses only the origins allowed", () => {
		const code = { sid: "ABCDEFGH", secret: "JKLMNPQRSTUVWXYZ" };
		const dev = pairLink(code, "https://app.lesefluss.dev");
		expect(dev).toBe("https://app.lesefluss.dev/pair#ABCDEFGH.JKLMNPQRSTUVWXYZ");
		expect(parsePairInput(dev)).toBeNull();
		expect(parsePairInput(dev, ["https://app.lesefluss.dev", "https://lesefluss.app"])).toEqual(
			code,
		);
		expect(parsePairInput(pairLink(code), ["https://app.lesefluss.dev"])).toBeNull();
	});

	it("draws every letter of the alphabet", () => {
		const seen = new Set(randomCodeText(4000));
		expect(seen.size).toBe(32);
	});
});

describe("pair protocol", () => {
	it("pairs, shows the same check word on both sides and carries messages both ways", async () => {
		const { initiator, responder } = await paired();
		expect(initiator.checkWord).toBe(responder.checkWord);
		const [first, second] = initiator.checkWord.split(" ");
		expect(PAIR_CHECK_WORDS).toContain(first);
		expect(PAIR_CHECK_WORDS).toContain(second);
		expect(await responder.open(await initiator.seal("hello", false))).toEqual({
			plaintext: "hello",
			final: false,
		});
		expect(await initiator.open(await responder.seal("back", true))).toEqual({
			plaintext: "back",
			final: true,
		});
	});

	it("has 256 different check words", () => {
		expect(new Set(PAIR_CHECK_WORDS).size).toBe(256);
	});

	it("fails a wrong secret after one try and gives no initiator proof", async () => {
		const { initiator, responder } = await handshake({ responderSecret: newPairSecret() });
		expect(await initiator.checkPeerProof(await responder.ownProof())).toBe(false);
		await expect(initiator.ownProof()).rejects.toBeInstanceOf(PairRefusedError);
		expect(await initiator.checkPeerProof(await responder.ownProof())).toBe(false);
		await expect(initiator.seal("x", true)).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("fails when the relay swaps in its own key", async () => {
		const { initiator, responder } = await handshake({ swapKey: true });
		expect(await initiator.checkPeerProof(await responder.ownProof())).toBe(false);
	});

	it("never lets the initiator prove first", async () => {
		const { initiator } = await handshake();
		await expect(initiator.ownProof()).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("refuses to seal or open before the peer's proof checked out", async () => {
		const { initiator, responder } = await handshake();
		await expect(responder.seal("x", false)).rejects.toBeInstanceOf(PairRefusedError);
		expect(await initiator.checkPeerProof(await responder.ownProof())).toBe(true);
		const blob = await initiator.seal("x", false);
		await expect(responder.open(blob)).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("refuses a tampered message and breaks the channel", async () => {
		const { initiator, responder } = await paired();
		const envelope = JSON.parse(await initiator.seal("secret", false));
		const flipped = envelope.d.startsWith("A")
			? `B${envelope.d.slice(1)}`
			: `A${envelope.d.slice(1)}`;
		await expect(
			responder.open(JSON.stringify({ ...envelope, d: flipped })),
		).rejects.toBeInstanceOf(PairRefusedError);
		await expect(responder.open(await initiator.seal("next", false))).rejects.toBeInstanceOf(
			PairRefusedError,
		);
	});

	it("refuses a final flag the sender did not set", async () => {
		const { initiator, responder } = await paired();
		const envelope = JSON.parse(await initiator.seal("x", false));
		await expect(responder.open(JSON.stringify({ ...envelope, f: true }))).rejects.toBeInstanceOf(
			PairRefusedError,
		);
	});

	it("refuses a replayed message", async () => {
		const { initiator, responder } = await paired();
		const blob = await initiator.seal("one", false);
		await responder.open(blob);
		await expect(responder.open(blob)).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("refuses messages out of order", async () => {
		const { initiator, responder } = await paired();
		await initiator.seal("one", false);
		const second = await initiator.seal("two", true);
		await expect(responder.open(second)).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("refuses a message reflected back to its sender", async () => {
		const { initiator } = await paired();
		const blob = await initiator.seal("one", false);
		await expect(initiator.open(blob)).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("refuses a cut-off message", async () => {
		const { initiator, responder } = await paired();
		const blob = await initiator.seal(encodeConfirm(), false);
		await expect(responder.open(blob.slice(0, blob.length - 10))).rejects.toBeInstanceOf(
			PairRefusedError,
		);
		const envelope = JSON.parse(await initiator.seal("x", true));
		await expect(
			responder.open(JSON.stringify({ ...envelope, d: envelope.d.slice(0, -4) })),
		).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("takes nothing after the final message", async () => {
		const { initiator, responder } = await paired();
		await responder.open(await initiator.seal("last", true));
		await expect(initiator.seal("more", false)).rejects.toBeInstanceOf(PairRefusedError);
	});

	it("refuses a key that is not a P-256 point", async () => {
		const a = await newPairKeyPair();
		await expect(
			PairChannel.derive({
				role: "initiator",
				code: { sid: "ABCDEFGH", secret: newPairSecret() },
				privateKey: a.privateKey,
				initiatorKey: a.publicKey,
				responderKey: "AAAA",
			}),
		).rejects.toBeInstanceOf(PairRefusedError);
	});
});

describe("pair messages", () => {
	const connection = {
		id: "0123abcd",
		kind: "s3" as const,
		label: "Home NAS",
		access: "own-key" as const,
		config: s3,
	};

	it("carries connections whole, without the plain-http confirmation", async () => {
		const { initiator, responder } = await paired();
		const opened = await responder.open(
			await initiator.seal(encodeConnections("Desktop", [connection]), true),
		);
		const message = decodePairMessage(opened.plaintext, opened.final);
		expect(message).toEqual({
			t: "connections",
			device: "Desktop",
			items: [
				{
					ok: true,
					connection: {
						...connection,
						config: { ...s3, plainHttpConfirmed: false },
						displayHost: "s3.example.com",
						plainHttp: false,
						sharedFrom: null,
					},
				},
			],
		});
	});

	it("refuses connections without the final flag and a confirm with it", () => {
		expect(() => decodePairMessage(encodeConnections("x", [connection]), false)).toThrow(
			PairRefusedError,
		);
		expect(() => decodePairMessage(encodeConfirm(), true)).toThrow(PairRefusedError);
		expect(decodePairMessage(encodeConfirm(), false)).toEqual({ t: "confirm" });
	});

	it("refuses more than the cap and an empty send", () => {
		expect(() => encodeConnections("x", [])).toThrow();
		const many = Array.from({ length: PAIR_MAX_CONNECTIONS + 1 }, (_, i) => ({
			...connection,
			id: `0123abc${i.toString(16).padStart(2, "0")}`,
		}));
		expect(() => encodeConnections("x", many)).toThrow();
		const raw = JSON.stringify({ t: "connections", device: "x", connections: many });
		expect(() => decodePairMessage(raw, true)).toThrow(PairRefusedError);
	});

	it("reports each bad connection and keeps the good ones", () => {
		const raw = JSON.stringify({
			t: "connections",
			device: "Phone",
			connections: [
				{ ...connection, id: "../etc" },
				{ ...connection, id: "0123abc1", config: { ...s3, endpoint: "ftp://x" } },
				{ ...connection, id: "0123abc2", kind: "opds" },
				{ ...connection, id: "0123abc3", config: { ...s3, bucket: "a/b" } },
				connection,
				connection,
			],
		});
		const message = decodePairMessage(raw, true);
		if (message.t !== "connections") throw new Error("expected connections");
		expect(message.items.map((item) => item.ok)).toEqual([false, false, false, false, true, false]);
		expect(message.items[0]).toMatchObject({ label: "Home NAS", problem: "Its id is not valid" });
		expect(message.items[5]).toMatchObject({ problem: "It was sent twice" });
	});

	it("scrubs credentials and control characters from labels and reports plain http", () => {
		const raw = JSON.stringify({
			t: "connections",
			device: "Phone\u0007",
			connections: [
				{
					...connection,
					label: `key ${s3.secretAccessKey}\u0000`,
					config: { ...s3, endpoint: "http://nas.local:9000" },
				},
				{ ...connection, id: "0123abce", label: s3.accessKeyId },
			],
		});
		const message = decodePairMessage(raw, true);
		if (message.t !== "connections") throw new Error("expected connections");
		expect(message.device).toBe("Phone");
		expect(message.items[0]).toMatchObject({
			ok: true,
			connection: { label: "key", plainHttp: true, displayHost: "nas.local:9000" },
		});
		expect(message.items[1]).toMatchObject({ ok: true, connection: { label: "s3.example.com" } });
	});
});
