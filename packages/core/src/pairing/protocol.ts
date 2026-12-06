import type { PairCode } from "./code";
import { PAIR_CHECK_WORDS } from "./words";

/** In the transcript and every key's info, so a peer on another version fails the proofs. */
export const PAIR_VERSION = "lesefluss-pair-v1";
/** The most a sealed message may carry, before encryption. */
export const PAIR_MAX_PLAINTEXT_BYTES = 16 * 1024;
/** Messages the relay takes from each side: the initiator's key, a proof, the confirm, the connections. */
export const PAIR_MESSAGES_PER_SIDE = 4;
/** What the relay takes per blob; a sealed PAIR_MAX_PLAINTEXT_BYTES message fits. */
export const PAIR_MAX_BLOB_CHARS = 64 * 1024;

export type PairRole = "initiator" | "responder";
export type PairScope = "self" | "account";
/** An account as the relay named it to this side. */
export type PairAccount = { userId: string; handle: string };
/**
 * Between two accounts, both are bound into every key and the transcript, so
 * a relay that names a different account to each side breaks the proofs.
 */
export type PairBinding = { scope: "account"; initiator: PairAccount; responder: PairAccount };
type Bytes = Uint8Array<ArrayBuffer>;

/** Any message, proof or key the channel will not take; never says which check failed. */
export class PairRefusedError extends Error {
	constructor() {
		super("E_PAIR_REFUSED");
		this.name = "PairRefusedError";
	}
}

const encoder = new TextEncoder();
const P256_RAW_LENGTH = 65;

export function toBase64Url(bytes: Uint8Array): string {
	let text = "";
	for (const byte of bytes) text += String.fromCharCode(byte);
	return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Bytes | null {
	if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
	try {
		const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return bytes;
	} catch {
		return null;
	}
}

/** Each part with its length first, so no two different part lists encode alike. */
function framed(...parts: (string | Uint8Array)[]): Bytes {
	const bytes = parts.map((part) => (typeof part === "string" ? encoder.encode(part) : part));
	const out = new Uint8Array(bytes.reduce((sum, part) => sum + 4 + part.length, 0));
	const view = new DataView(out.buffer);
	let at = 0;
	for (const part of bytes) {
		view.setUint32(at, part.length);
		out.set(part, at + 4);
		at += 4 + part.length;
	}
	return out;
}

/** Ephemeral: the private key cannot be exported, is never stored and goes with the session. */
export async function newPairKeyPair(): Promise<{ privateKey: CryptoKey; publicKey: string }> {
	const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
		"deriveBits",
	]);
	const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
	return { privateKey: pair.privateKey, publicKey: toBase64Url(raw) };
}

function publicKeyBytes(publicKey: string): Bytes {
	const bytes = fromBase64Url(publicKey);
	if (!bytes || bytes.length !== P256_RAW_LENGTH || bytes[0] !== 4) throw new PairRefusedError();
	return bytes;
}

/**
 * The initiator publishes this in place of its key and reveals the key only
 * once the responder's is fixed, so no side can try keys until the 16-bit
 * check word matches the one on another device.
 */
export async function pairKeyCommitment(publicKey: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		framed(PAIR_VERSION, "commit", publicKeyBytes(publicKey)),
	);
	return toBase64Url(new Uint8Array(digest));
}

export type PairEnvelope = { c: number; f: boolean; d: string };

function parseEnvelope(blob: string): PairEnvelope {
	if (blob.length > PAIR_MAX_BLOB_CHARS) throw new PairRefusedError();
	let value: unknown;
	try {
		value = JSON.parse(blob);
	} catch {
		throw new PairRefusedError();
	}
	const { c, f, d } = (value ?? {}) as Record<string, unknown>;
	if (!Number.isSafeInteger(c) || typeof f !== "boolean" || typeof d !== "string") {
		throw new PairRefusedError();
	}
	return { c: c as number, f, d };
}

function nonceOf(counter: number): Bytes {
	const nonce = new Uint8Array(12);
	new DataView(nonce.buffer).setUint32(8, counter);
	return nonce;
}

/**
 * One side of a paired session. The responder proves it knows the secret
 * first; the initiator checks that proof before giving one of its own, so a
 * wrong secret costs one try and the relay never holds a proof to guess
 * against. Nothing is sealed or opened before the peer's proof checked out,
 * and the first refusal breaks the channel for good.
 */
export class PairChannel {
	private peerVerified = false;
	private broken = false;
	private sent = 0;
	private received = 0;
	private sentFinal = false;
	private receivedFinal = false;

	private constructor(
		readonly role: PairRole,
		readonly checkWord: string,
		private readonly sid: string,
		private readonly transcript: Bytes,
		private readonly macKey: CryptoKey,
		private readonly sendKey: CryptoKey,
		private readonly receiveKey: CryptoKey,
	) {}

	static async derive(input: {
		role: PairRole;
		code: PairCode;
		privateKey: CryptoKey;
		initiatorKey: string;
		responderKey: string;
		binding?: PairBinding;
	}): Promise<PairChannel> {
		const { role, code, binding } = input;
		// Absent between devices of one account, so that derivation stays byte for byte as it was.
		const bound = binding
			? [
					binding.scope,
					binding.initiator.userId,
					binding.initiator.handle,
					binding.responder.userId,
					binding.responder.handle,
				]
			: [];
		const pubA = publicKeyBytes(input.initiatorKey);
		const pubB = publicKeyBytes(input.responderKey);
		let peer: CryptoKey;
		try {
			peer = await crypto.subtle.importKey(
				"raw",
				role === "initiator" ? pubB : pubA,
				{ name: "ECDH", namedCurve: "P-256" },
				false,
				[],
			);
		} catch {
			throw new PairRefusedError();
		}
		const shared = await crypto.subtle.deriveBits(
			{ name: "ECDH", public: peer },
			input.privateKey,
			256,
		);
		const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, [
			"deriveKey",
			"deriveBits",
		]);
		const hkdf = (label: string) => ({
			name: "HKDF",
			hash: "SHA-256",
			salt: encoder.encode(code.secret),
			info: framed(PAIR_VERSION, label, code.sid, pubA, pubB, ...bound),
		});
		const aes = (label: string) =>
			crypto.subtle.deriveKey(hkdf(label), ikm, { name: "AES-GCM", length: 256 }, false, [
				"encrypt",
				"decrypt",
			]);
		const [macKey, toResponder, toInitiator, sas] = await Promise.all([
			crypto.subtle.deriveKey(
				hkdf("mac"),
				ikm,
				{ name: "HMAC", hash: "SHA-256", length: 256 },
				false,
				["sign", "verify"],
			),
			aes("a-to-b"),
			aes("b-to-a"),
			crypto.subtle.deriveBits(hkdf("sas"), ikm, 16),
		]);
		const sasBytes = new Uint8Array(sas);
		const checkWord = `${PAIR_CHECK_WORDS[sasBytes[0]]} ${PAIR_CHECK_WORDS[sasBytes[1]]}`;
		const transcript = framed(PAIR_VERSION, code.sid, pubA, pubB, ...bound);
		return role === "initiator"
			? new PairChannel(role, checkWord, code.sid, transcript, macKey, toResponder, toInitiator)
			: new PairChannel(role, checkWord, code.sid, transcript, macKey, toInitiator, toResponder);
	}

	get verified(): boolean {
		return this.peerVerified && !this.broken;
	}

	private letter(role: PairRole): string {
		return role === "initiator" ? "A" : "B";
	}

	private peerRole(): PairRole {
		return this.role === "initiator" ? "responder" : "initiator";
	}

	/** The initiator gives its proof only once the responder's checked out. */
	async ownProof(): Promise<string> {
		if (this.broken || (this.role === "initiator" && !this.peerVerified)) {
			throw new PairRefusedError();
		}
		const mac = await crypto.subtle.sign(
			"HMAC",
			this.macKey,
			framed(this.letter(this.role), this.transcript),
		);
		return toBase64Url(new Uint8Array(mac));
	}

	/** False breaks the channel: the session must end, nothing more is sealed or opened. */
	async checkPeerProof(proof: string): Promise<boolean> {
		if (this.broken || this.peerVerified) {
			this.broken = true;
			return false;
		}
		const mac = fromBase64Url(proof);
		const ok =
			mac !== null &&
			mac.length === 32 &&
			(await crypto.subtle.verify(
				"HMAC",
				this.macKey,
				mac,
				framed(this.letter(this.peerRole()), this.transcript),
			));
		if (ok) this.peerVerified = true;
		else this.broken = true;
		return ok;
	}

	private aad(role: PairRole, counter: number, final: boolean): Bytes {
		return framed(PAIR_VERSION, this.sid, this.letter(role), String(counter), final ? "1" : "0");
	}

	async seal(plaintext: string, final: boolean): Promise<string> {
		const bytes = encoder.encode(plaintext);
		if (!this.verified || this.sentFinal || bytes.length > PAIR_MAX_PLAINTEXT_BYTES) {
			throw new PairRefusedError();
		}
		const counter = ++this.sent;
		if (final) this.sentFinal = true;
		const data = await crypto.subtle.encrypt(
			{
				name: "AES-GCM",
				iv: nonceOf(counter),
				additionalData: this.aad(this.role, counter, final),
			},
			this.sendKey,
			bytes,
		);
		const envelope: PairEnvelope = { c: counter, f: final, d: toBase64Url(new Uint8Array(data)) };
		return JSON.stringify(envelope);
	}

	/** Takes only the next message in order from the peer; anything else breaks the channel. */
	async open(blob: string): Promise<{ plaintext: string; final: boolean }> {
		try {
			if (!this.verified || this.receivedFinal) throw new PairRefusedError();
			const envelope = parseEnvelope(blob);
			const data = fromBase64Url(envelope.d);
			if (!data || envelope.c !== this.received + 1) throw new PairRefusedError();
			let plain: ArrayBuffer;
			try {
				plain = await crypto.subtle.decrypt(
					{
						name: "AES-GCM",
						iv: nonceOf(envelope.c),
						additionalData: this.aad(this.peerRole(), envelope.c, envelope.f),
					},
					this.receiveKey,
					data,
				);
			} catch {
				throw new PairRefusedError();
			}
			if (plain.byteLength > PAIR_MAX_PLAINTEXT_BYTES) throw new PairRefusedError();
			this.received = envelope.c;
			if (envelope.f) this.receivedFinal = true;
			return {
				plaintext: new TextDecoder("utf-8", { fatal: true }).decode(plain),
				final: envelope.f,
			};
		} catch (err) {
			this.broken = true;
			throw err instanceof PairRefusedError ? err : new PairRefusedError();
		}
	}
}
