import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isSecretKey } from "./secret-keys";

/** The error message the renderer maps to "install a keyring" (services/secure-store). */
export const KEYRING_REQUIRED = "E_NO_KEYRING";

export type Cipher = {
	/** False without a keyring, and on Linux's basic_text backend, whose key is hardcoded. */
	isSecure(): boolean;
	encrypt(text: string): Buffer;
	decrypt(data: Buffer): string;
};

export type SecretStore = {
	get(key: string): Promise<string | null>;
	set(key: string, value: string): Promise<void>;
	remove(key: string): Promise<void>;
	clear(): Promise<void>;
};

const ENC_PREFIX = "enc:v1:";

/**
 * Credentials as keyring-encrypted values in one JSON file. A write is on disk
 * before its promise resolves, so a token survives a quit right after sign-in, and
 * nothing is ever written without the keyring: a value that is not ciphertext is
 * never stored and never read back.
 */
export function createSecretStore(
	file: string,
	cipher: Cipher,
	isKey: (key: unknown) => key is string = isSecretKey,
): SecretStore {
	const temp = `${file}.tmp`;
	let cache: Record<string, string> | null = null;
	let writes: Promise<void> = Promise.resolve();

	async function load(): Promise<Record<string, string>> {
		if (cache) return cache;
		try {
			const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
			cache =
				parsed && typeof parsed === "object" && !Array.isArray(parsed)
					? (parsed as Record<string, string>)
					: {};
		} catch (err) {
			// Any other read error must not count as empty: the next write would drop every secret.
			if (!(err instanceof SyntaxError) && (err as NodeJS.ErrnoException).code !== "ENOENT")
				throw err;
			cache = {};
		}
		return cache;
	}

	/** Read-modify-write in one queue; the cache takes the new data only once it is on disk. */
	function update(change: (data: Record<string, string>) => boolean): Promise<void> {
		const next = writes.then(async () => {
			const data = { ...(await load()) };
			if (!change(data)) return;
			await mkdir(path.dirname(file), { recursive: true });
			await writeFile(temp, JSON.stringify(data), { encoding: "utf8", mode: 0o600 });
			await rename(temp, file);
			cache = data;
		});
		writes = next.catch(() => {});
		return next;
	}

	function assertKey(key: string): void {
		if (!isKey(key)) throw new Error("secrets: not a secret key");
	}

	return {
		async get(key) {
			assertKey(key);
			const raw = (await load())[key];
			if (typeof raw !== "string" || !raw.startsWith(ENC_PREFIX)) return null;
			try {
				return cipher.decrypt(Buffer.from(raw.slice(ENC_PREFIX.length), "base64"));
			} catch {
				// The keyring changed or is gone: the user signs in again.
				return null;
			}
		},
		async set(key, value) {
			assertKey(key);
			if (!cipher.isSecure()) throw new Error(KEYRING_REQUIRED);
			const sealed = ENC_PREFIX + cipher.encrypt(value).toString("base64");
			await update((data) => {
				data[key] = sealed;
				return true;
			});
		},
		async remove(key) {
			assertKey(key);
			await update((data) => key in data && delete data[key]);
		},
		clear() {
			const next = writes.then(async () => {
				await rm(file, { force: true });
				await rm(temp, { force: true });
				cache = {};
			});
			writes = next.catch(() => {});
			return next;
		},
	};
}
