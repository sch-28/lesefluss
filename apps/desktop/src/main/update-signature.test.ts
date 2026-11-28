import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	fileDigest,
	fileDigestSync,
	isDigestSigned,
	privateKeyFromBase64,
	signDigest,
} from "../../scripts/update-signing.mjs";
import { UPDATE_PUBLIC_KEY_B64 } from "./update-key";
import { parseUpdatePublicKey, signatureUrl } from "./update-signature";

const SCRIPTS = path.join(import.meta.dirname, "..", "..", "scripts");

function testKeypair() {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
	return { publicKeyB64: raw.toString("base64"), privateKey };
}

function key(base64: string) {
	const parsed = parseUpdatePublicKey(base64);
	if (!parsed) throw new Error("key expected");
	return parsed;
}

const dirs: string[] = [];
function tempDir(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "lesefluss-sig-"));
	dirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("update signature", () => {
	const digest = fileDigestSync(import.meta.filename);

	it("accepts the signature of the exact file and version under the baked key", () => {
		const { publicKeyB64, privateKey } = testKeypair();
		const signature = signDigest("3.2.0", digest, privateKey);
		expect(isDigestSigned("3.2.0", digest, `${signature}\n`, key(publicKeyB64))).toBe(true);
	});

	it("refuses a changed file, another version, another key's signature and garbage", () => {
		const { publicKeyB64, privateKey } = testKeypair();
		const other = testKeypair();
		const k = key(publicKeyB64);
		const signature = signDigest("3.2.0", digest, privateKey);
		const changed = Buffer.from(digest);
		changed[0] ^= 1;
		expect(isDigestSigned("3.2.0", changed, signature, k)).toBe(false);
		// An older signed build republished as a newer version.
		expect(isDigestSigned("99.0.0", digest, signature, k)).toBe(false);
		expect(isDigestSigned("3.2.0", digest, signDigest("3.2.0", digest, other.privateKey), k)).toBe(
			false,
		);
		expect(isDigestSigned("3.2.0", digest, "", k)).toBe(false);
		expect(isDigestSigned("3.2.0", digest, "not base64 at all", k)).toBe(false);
	});

	it("hashes a file the same streamed and read in chunks", async () => {
		const file = path.join(tempDir(), "big.AppImage");
		writeFileSync(file, Buffer.alloc(3 * (1 << 20) + 17, 7));
		expect((await fileDigest(file)).equals(fileDigestSync(file))).toBe(true);
	});

	it("has no key when none is configured and refuses a key of the wrong size", () => {
		expect(parseUpdatePublicKey("")).toBeNull();
		expect(() => parseUpdatePublicKey(Buffer.alloc(16).toString("base64"))).toThrow(/32 bytes/);
		expect(() => parseUpdatePublicKey(UPDATE_PUBLIC_KEY_B64)).not.toThrow();
	});

	it("looks for the .sig beside the asset on the version's release", () => {
		expect(signatureUrl("sch-28/lesefluss", "3.2.0", "Lesefluss-3.2.0-x86_64.AppImage")).toBe(
			"https://github.com/sch-28/lesefluss/releases/download/v3.2.0/Lesefluss-3.2.0-x86_64.AppImage.sig",
		);
	});
});

describe("the CI signing scripts", () => {
	it("sign a file with a key from gen-update-keypair that the app accepts", () => {
		const dir = tempDir();
		const keyFile = path.join(dir, "signing-key");
		const gen = spawnSync(
			process.execPath,
			[path.join(SCRIPTS, "gen-update-keypair.mjs"), keyFile],
			{
				encoding: "utf8",
			},
		);
		expect(gen.status).toBe(0);
		const privateB64 = readFileSync(keyFile, "utf8");
		expect(gen.stdout).not.toContain(privateB64);
		const publicB64 = gen.stdout.split("\n")[1];

		const file = path.join(dir, "Lesefluss-3.2.0-x86_64.AppImage");
		writeFileSync(file, "an AppImage");
		const signed = spawnSync(
			process.execPath,
			[path.join(SCRIPTS, "sign-appimage.mjs"), "3.2.0", file],
			{ env: { ...process.env, UPDATE_SIGNING_KEY: privateB64 }, encoding: "utf8" },
		);
		expect(signed.status).toBe(0);
		const signature = readFileSync(`${file}.sig`, "utf8");
		expect(isDigestSigned("3.2.0", fileDigestSync(file), signature, key(publicB64))).toBe(true);
		expect(() => privateKeyFromBase64(privateB64)).not.toThrow();
	});

	it("refuse to sign without a key, and verify-appimage fails without a baked key", () => {
		const file = path.join(tempDir(), "Lesefluss-3.2.0-x86_64.AppImage");
		writeFileSync(file, "an AppImage");
		const signed = spawnSync(
			process.execPath,
			[path.join(SCRIPTS, "sign-appimage.mjs"), "3.2.0", file],
			{ env: { ...process.env, UPDATE_SIGNING_KEY: "" }, encoding: "utf8" },
		);
		expect(signed.status).toBe(1);
		if (UPDATE_PUBLIC_KEY_B64) return;
		writeFileSync(`${file}.sig`, "x");
		const verified = spawnSync(
			process.execPath,
			[path.join(SCRIPTS, "verify-appimage.mjs"), "3.2.0", file],
			{ encoding: "utf8" },
		);
		expect(verified.status).toBe(1);
	});
});
