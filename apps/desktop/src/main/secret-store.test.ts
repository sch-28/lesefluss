import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isSecretKey, isSecretValue, MAX_SECRET_LENGTH } from "./secret-keys";
import { type Cipher, createSecretStore, KEYRING_REQUIRED } from "./secret-store";

const reversed: Cipher = {
	isSecure: () => true,
	encrypt: (text) => Buffer.from([...text].reverse().join(""), "utf8"),
	decrypt: (data) => [...data.toString("utf8")].reverse().join(""),
};
const noKeyring: Cipher = { ...reversed, isSecure: () => false };

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function fresh(cipher: Cipher = reversed) {
	dir = mkdtempSync(path.join(os.tmpdir(), "lesefluss-secrets-"));
	const file = path.join(dir, "secrets.json");
	return { file, store: createSecretStore(file, cipher) };
}

describe("secret store", () => {
	it("keeps only ciphertext on disk, owner-readable, and reads it back", async () => {
		const { file, store } = fresh();
		await store.set("sync_token", "tok-123");
		const raw = readFileSync(file, "utf8");
		expect(raw).not.toContain("tok-123");
		expect(JSON.parse(raw).sync_token).toMatch(/^enc:v1:/);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(readdirSync(dir)).toEqual(["secrets.json"]);
		expect(await store.get("sync_token")).toBe("tok-123");
		expect(await createSecretStore(file, reversed).get("sync_token")).toBe("tok-123");
	});

	it("fails closed without a keyring and writes nothing", async () => {
		const { store } = fresh(noKeyring);
		await expect(store.set("sync_token", "tok")).rejects.toThrow(KEYRING_REQUIRED);
		await expect(store.set("connector-secret:abc", "pw")).rejects.toThrow(KEYRING_REQUIRED);
		expect(readdirSync(dir)).toEqual([]);
	});

	it("never reads back a plain value or one the keyring can no longer decrypt", async () => {
		const { file } = fresh();
		writeFileSync(file, JSON.stringify({ sync_token: "plain", sync_auth_verifier: "enc:v1:AAAA" }));
		const broken = createSecretStore(file, {
			...reversed,
			decrypt: () => {
				throw new Error("keyring changed");
			},
		});
		expect(await broken.get("sync_token")).toBeNull();
		expect(await broken.get("sync_auth_verifier")).toBeNull();
	});

	it("reads a damaged file as empty", async () => {
		const { file } = fresh();
		writeFileSync(file, "{not json");
		expect(await createSecretStore(file, reversed).get("sync_token")).toBeNull();
	});

	it("removes one key and clears all of them, file included", async () => {
		const { file, store } = fresh();
		await store.set("sync_token", "a");
		await store.set("sync_pending_sign_out", '["b"]');
		await store.remove("sync_token");
		expect(await store.get("sync_token")).toBeNull();
		expect(await store.get("sync_pending_sign_out")).toBe('["b"]');
		await store.clear();
		expect(await store.get("sync_pending_sign_out")).toBeNull();
		expect(readdirSync(dir)).toEqual([]);
		expect(await createSecretStore(file, reversed).get("sync_pending_sign_out")).toBeNull();
	});

	it("removes a write left half done by a crash when it clears", async () => {
		const { file, store } = fresh();
		await store.set("sync_token", "a");
		writeFileSync(`${file}.tmp`, "{}");
		await store.clear();
		expect(readdirSync(dir)).toEqual([]);
	});

	it("does not hand out a value whose write failed", async () => {
		const { file, store } = fresh();
		await store.set("sync_token", "old");
		mkdirSync(`${file}.tmp`);
		await expect(store.set("sync_token", "new")).rejects.toThrow();
		expect(await store.get("sync_token")).toBe("old");
	});

	it("keeps the stored secrets when the file cannot be read", async () => {
		const { file, store } = fresh();
		await store.set("sync_token", "a");
		chmodSync(file, 0o000);
		const locked = createSecretStore(file, reversed);
		await expect(locked.set("sync_auth_verifier", "b")).rejects.toThrow();
		chmodSync(file, 0o600);
		expect(await locked.get("sync_token")).toBe("a");
		expect(await store.get("sync_token")).toBe("a");
	});

	it("keeps every one of several writes in flight at once", async () => {
		const { file, store } = fresh();
		await Promise.all([
			store.set("sync_token", "a"),
			store.set("sync_auth_verifier", "b"),
			store.set("connector-secret:x", "c"),
		]);
		const reread = createSecretStore(file, reversed);
		expect(await reread.get("sync_token")).toBe("a");
		expect(await reread.get("sync_auth_verifier")).toBe("b");
		expect(await reread.get("connector-secret:x")).toBe("c");
	});

	it("refuses a key that is not a secret", async () => {
		const { store } = fresh();
		await expect(store.set("sync_user_email", "x")).rejects.toThrow("not a secret key");
		await expect(store.get("__proto__")).rejects.toThrow("not a secret key");
	});
});

describe("secret keys", () => {
	it("allows the sync credentials and connector secrets only", () => {
		for (const key of [
			"sync_token",
			"sync_auth_verifier",
			"sync_pending_sign_out",
			"connector-secret:a1_B-",
		]) {
			expect(isSecretKey(key)).toBe(true);
		}
		for (const key of [
			"sync_user_email",
			"connector-secret:",
			"connector-secret:../x",
			`connector-secret:${"a".repeat(65)}`,
			"__proto__",
			42,
			null,
		]) {
			expect(isSecretKey(key)).toBe(false);
		}
	});

	it("allows string values up to the limit", () => {
		expect(isSecretValue("x".repeat(MAX_SECRET_LENGTH))).toBe(true);
		expect(isSecretValue("x".repeat(MAX_SECRET_LENGTH + 1))).toBe(false);
		expect(isSecretValue(1)).toBe(false);
	});
});
