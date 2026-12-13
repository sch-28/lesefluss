import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	answerOriginal,
	createOriginalsStore,
	type OriginalRequestRecord,
	type OriginalsStore,
	parseRange,
} from "./originals-store";

const APP = "app://localhost";
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

let dir: string;
let store: OriginalsStore;
let outside: string;

beforeEach(async () => {
	dir = await mkdtemp(path.join(os.tmpdir(), "originals-test-"));
	store = createOriginalsStore(path.join(dir, "originals"));
	outside = path.join(dir, "outside");
	await writeFile(outside, "secret");
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

async function storeFile(bytes: Uint8Array, ext = "cbz"): Promise<string> {
	const part = await store.begin();
	await store.append(part, bytes);
	const name = `${sha(bytes)}.${ext}`;
	await store.commit(part, name);
	return name;
}

describe("parseRange", () => {
	it("reads one explicit, open or suffix range, clamped to the file", () => {
		expect(parseRange(null, 10)).toBeNull();
		expect(parseRange("bytes=2-5", 10)).toEqual({ start: 2, end: 5 });
		expect(parseRange("bytes=2-", 10)).toEqual({ start: 2, end: 9 });
		expect(parseRange("bytes=8-100", 10)).toEqual({ start: 8, end: 9 });
		expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
	});

	it("refuses what it cannot answer exactly", () => {
		for (const header of [
			"bytes=10-12",
			"bytes=5-2",
			"bytes=-0",
			"bytes=-",
			"items=1-2",
			"bytes=0-1,4-5",
		])
			expect(parseRange(header, 10)).toBe("invalid");
		expect(parseRange("bytes=0-0", 0)).toBe("invalid");
	});
});

describe("the store", () => {
	it("keeps a part under its name only once committed", async () => {
		const bytes = new TextEncoder().encode("a comic");
		const part = await store.begin();
		await store.append(part, bytes.subarray(0, 3));
		await store.append(part, bytes.subarray(3));
		const name = `${sha(bytes)}.cbz`;
		expect(await store.has(name)).toBe(false);
		await store.commit(part, name);
		expect(await store.has(name, bytes.byteLength)).toBe(true);
		expect(await store.has(name, 1)).toBe(false);
		expect(await store.size(name)).toBe(bytes.byteLength);
		expect((await store.list()).map((f) => f.name)).toEqual([name]);
		await store.remove(name);
		expect(await store.list()).toEqual([]);
	});

	it("refuses every name that is not a store name, so nothing leaves the folder", async () => {
		for (const name of [
			"../outside",
			"/etc/passwd",
			"a/b.cbz",
			"x.cbz",
			`${"a".repeat(64)}.CBZ`,
			"",
		]) {
			await expect(store.has(name)).rejects.toThrow("BAD_NAME");
			await expect(store.remove(name)).rejects.toThrow("BAD_NAME");
		}
		const part = await store.begin();
		await expect(store.rename(part, "../outside")).rejects.toThrow("BAD_NAME");
		await expect(store.append(`${"a".repeat(64)}.cbz`, new Uint8Array(1))).rejects.toThrow(
			"BAD_NAME",
		);
	});

	it("gives a part only the stored name of its own SHA-256, also after a restart", async () => {
		const bytes = new TextEncoder().encode("a comic");
		const part = await store.begin();
		await store.append(part, bytes);
		await expect(store.commit(part, `${"a".repeat(64)}.cbz`)).rejects.toThrow("BAD_NAME");
		expect((await store.list()).map((f) => f.name)).toEqual([part]);

		const later = await store.begin();
		await store.append(later, bytes);
		const restarted = createOriginalsStore(store.root);
		await expect(restarted.commit(later, `${"c".repeat(64)}.cbz`)).rejects.toThrow("BAD_NAME");
		await restarted.commit(later, `${sha(bytes)}.cbz`);
		expect(await restarted.has(`${sha(bytes)}.cbz`, bytes.byteLength)).toBe(true);
	});

	it("hashes appends sent together in the order they reach the part", async () => {
		const enc = new TextEncoder();
		const part = await store.begin();
		const chunks = ["one ", "two ", "three"].map((c) => enc.encode(c));
		const committed = Promise.all(chunks.map((c) => store.append(part, c))).then(() =>
			store.commit(part, `${sha(enc.encode("one two three"))}.cbz`),
		);
		await expect(committed).resolves.toBeUndefined();
	});

	it("never renames a stored file, only a part", async () => {
		const name = await storeFile(new TextEncoder().encode("x"));
		await expect(store.rename(name, name)).rejects.toThrow("BAD_NAME");
	});

	it("refuses an append that would grow a part past the cap", async () => {
		const capped = createOriginalsStore(store.root, { partMaxBytes: 4 });
		const part = await capped.begin();
		await capped.append(part, new Uint8Array(3));
		await expect(capped.append(part, new Uint8Array(2))).rejects.toThrow("FILE_TOO_LARGE");
		await capped.append(part, new Uint8Array(1));
	});

	it("never appends to a part begin did not make", async () => {
		await expect(store.append("incoming-made-up.part", new Uint8Array(1))).rejects.toThrow();
		expect(await store.list()).toEqual([]);
	});

	it("does not count a link under a store name as a file", async () => {
		await store.begin();
		const name = `${"b".repeat(64)}.pdf`;
		await symlink(outside, path.join(store.root, name));
		expect(await store.has(name)).toBe(false);
	});

	it("reports the free space of its disk", async () => {
		expect(await store.freeBytes()).toBeGreaterThan(0);
	});
});

describe("importFile", () => {
	async function sourceOf(size: number): Promise<{ file: string; bytes: Uint8Array }> {
		const bytes = new Uint8Array(size).map((_, i) => i % 251);
		const file = path.join(dir, "picked.cbz");
		await writeFile(file, bytes);
		return { file, bytes };
	}

	it("copies the file into a part and hashes it in the same pass", async () => {
		const { file, bytes } = await sourceOf(3 * 1024 * 1024 + 17);
		const seen: number[] = [];
		const result = await store.importFile(file, {
			maxBytes: 10 * 1024 ** 2,
			onBytes: (n) => seen.push(n),
		});
		expect(result.sha256).toBe(sha(bytes));
		expect(result.size).toBe(bytes.byteLength);
		expect(seen.at(-1)).toBe(bytes.byteLength);
		expect(await store.has(result.part, bytes.byteLength)).toBe(true);
	});

	it("leaves no part behind when cancelled midway", async () => {
		const { file } = await sourceOf(4 * 1024 * 1024);
		const controller = new AbortController();
		const copy = store.importFile(file, {
			maxBytes: 10 * 1024 ** 2,
			signal: controller.signal,
			chunkDelayMs: 20,
			onBytes: () => controller.abort(),
		});
		await expect(copy).rejects.toThrow("CANCELLED");
		expect(await readdir(store.root)).toEqual([]);
	});

	it("refuses a file over the limit before it copies anything", async () => {
		const { file } = await sourceOf(2048);
		await expect(store.importFile(file, { maxBytes: 1024 })).rejects.toThrow("FILE_TOO_LARGE");
		expect(await store.list()).toEqual([]);
	});

	it("refuses a folder, a missing file and a relative path", async () => {
		await expect(store.importFile(dir, { maxBytes: 1024 })).rejects.toThrow("FILE_READ_FAILED");
		await expect(store.importFile(path.join(dir, "gone"), { maxBytes: 1024 })).rejects.toThrow(
			"FILE_READ_FAILED",
		);
		await expect(store.importFile("picked.cbz", { maxBytes: 1024 })).rejects.toThrow(
			"FILE_READ_FAILED",
		);
	});
});

describe("answerOriginal", () => {
	const request = (
		url: string,
		init: { range?: string; origin?: string | null; method?: string } = {},
	) => {
		const headers = new Headers();
		if (init.origin !== null) headers.set("Origin", init.origin ?? APP);
		if (init.range) headers.set("Range", init.range);
		return new Request(url, { method: init.method ?? "GET", headers });
	};
	const records: OriginalRequestRecord[] = [];
	const answer = (req: Request) =>
		answerOriginal(store, req, { pageOrigin: APP, onServed: (r) => records.push(r) });

	beforeEach(() => {
		records.length = 0;
	});

	it("answers a range with 206 and exactly those bytes", async () => {
		const bytes = new Uint8Array(1000).map((_, i) => i % 256);
		const name = await storeFile(bytes);
		const res = await answer(request(`original://local/${name}`, { range: "bytes=100-199" }));
		expect(res.status).toBe(206);
		expect(res.headers.get("Content-Range")).toBe("bytes 100-199/1000");
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe(APP);
		expect(res.headers.get("Access-Control-Expose-Headers")).toContain("Content-Range");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes.subarray(100, 200));
		expect(records).toEqual([{ name, range: "bytes=100-199", status: 206, bytes: 100 }]);
	});

	it("answers without a range with the whole file", async () => {
		const bytes = new TextEncoder().encode("whole book");
		const name = await storeFile(bytes, "epub");
		const res = await answer(request(`original://local/${name}`));
		expect(res.status).toBe(200);
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
	});

	it("answers a range past the end with 416", async () => {
		const name = await storeFile(new Uint8Array(10));
		const res = await answer(request(`original://local/${name}`, { range: "bytes=10-20" }));
		expect(res.status).toBe(416);
		expect(res.headers.get("Content-Range")).toBe("bytes */10");
	});

	it("serves nothing outside the store and no parts", async () => {
		const name = await storeFile(new Uint8Array(10));
		const part = await store.begin();
		for (const url of [
			"original://local/../outside",
			"original://local/%2e%2e/outside",
			`original://local/${part}`,
			`original://elsewhere/${name}`,
			`original://local/${name}?x=1`,
			`original://local/sub/${name}`,
		])
			expect((await answer(request(url))).status, url).toBe(404);
		expect((await answer(request(`original://local/${name}`, { method: "POST" }))).status).toBe(
			405,
		);
	});

	it("names only the app's page, whatever Origin the request names", async () => {
		const name = await storeFile(new Uint8Array(10));
		for (const origin of [null, "https://evil.example"]) {
			const res = await answer(request(`original://local/${name}`, { origin, range: "bytes=0-1" }));
			expect(res.status).toBe(206);
			expect(res.headers.get("Access-Control-Allow-Origin")).toBe(APP);
		}
		const preflight = await answer(request("original://local/x", { method: "OPTIONS" }));
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("Access-Control-Allow-Headers")).toBe("Range");
		expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(APP);
	});

	it("reads a byte range of a stored file, and nothing past its end or outside the store", async () => {
		const name = await storeFile(new TextEncoder().encode("0123456789"));
		expect(new TextDecoder().decode(await store.readRange(name, 3, 4))).toBe("3456");
		await expect(store.readRange(name, 8, 4)).rejects.toThrow("NOT_FOUND");
		await expect(store.readRange("../outside", 0, 1)).rejects.toThrow("BAD_NAME");
		await expect(store.readRange(`${"c".repeat(64)}.cbz`, 0, 1)).rejects.toThrow("NOT_FOUND");
	});
});
