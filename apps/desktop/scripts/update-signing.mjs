// The AppImage update signature, shared by the app (src/main/update-signature.ts) and CI
// (sign-appimage.mjs, verify-appimage.mjs). Keys are the raw 32 bytes, base64; a .sig is
// the base64 of the 64-byte Ed25519 signature over signedMessage().
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { closeSync, createReadStream, openSync, readSync } from "node:fs";

const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const RAW_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;

function rawKey(base64, what) {
	const raw = Buffer.from(base64, "base64");
	if (raw.length !== RAW_KEY_BYTES) throw new Error(`${what} must be 32 bytes, base64`);
	return raw;
}

export function publicKeyFromBase64(base64) {
	return createPublicKey({
		key: Buffer.concat([SPKI_ED25519_PREFIX, rawKey(base64, "update public key")]),
		format: "der",
		type: "spki",
	});
}

export function privateKeyFromBase64(base64) {
	return createPrivateKey({
		key: Buffer.concat([PKCS8_ED25519_PREFIX, rawKey(base64, "update signing key")]),
		format: "der",
		type: "pkcs8",
	});
}

// The version is signed with the file: a feed cannot republish an older signed AppImage
// as a newer version and so roll installs back.
export function signedMessage(version, digest) {
	return Buffer.concat([Buffer.from(`lesefluss-appimage\0${version}\0`, "utf8"), digest]);
}

export async function fileDigest(file) {
	const hash = createHash("sha512");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest();
}

export function fileDigestSync(file) {
	const hash = createHash("sha512");
	const fd = openSync(file, "r");
	try {
		const chunk = Buffer.alloc(1 << 20);
		let read = readSync(fd, chunk);
		while (read > 0) {
			hash.update(chunk.subarray(0, read));
			read = readSync(fd, chunk);
		}
	} finally {
		closeSync(fd);
	}
	return hash.digest();
}

export function signDigest(version, digest, privateKey) {
	return sign(null, signedMessage(version, digest), privateKey).toString("base64");
}

export function isDigestSigned(version, digest, signature, publicKey) {
	const bytes = Buffer.from(signature.trim(), "base64");
	if (bytes.length !== SIGNATURE_BYTES) return false;
	return verify(null, signedMessage(version, digest), publicKey, bytes);
}
