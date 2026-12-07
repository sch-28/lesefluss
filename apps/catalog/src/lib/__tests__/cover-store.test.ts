// @vitest-environment node
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../error-tracking.js", () => ({ captureException: vi.fn() }));

const { diskCoverStore } = await import("../cover-store.js");
type CachedCover = import("../cover-cache.js").CachedCover;

const URL_A = "https://www.gutenberg.org/cache/epub/84/pg84.cover.medium.jpg";

function cover(fill: number, at: number, size = 100, contentType = "image/jpeg"): CachedCover {
	return {
		coverUrl: URL_A,
		contentType,
		bytes: new Uint8Array(size).fill(fill),
		fetchedAt: new Date(Date.UTC(2026, 10, 1) + at * 1000),
	};
}

/** On-disk size of a 100-byte JPEG cover: the header line plus the bytes. */
const ONE =
	JSON.stringify({ coverUrl: URL_A, contentType: "image/jpeg", size: 100 }).length + 1 + 100;

let root: string;
let dir: string;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "cover-store-"));
	dir = join(root, "covers");
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

const files = async () => (await readdir(dir)).sort();

describe("diskCoverStore", () => {
	it("round-trips a cover with its url, type and fetch time, and replaces it on a second put", async () => {
		const store = diskCoverStore(dir);
		expect(await store.read("gutenberg:84")).toBeNull();

		await store.put("gutenberg:84", cover(1, 0));
		await store.put("gutenberg:84", cover(2, 5, 120, "image/png"));

		expect(await store.read("gutenberg:84")).toEqual(cover(2, 5, 120, "image/png"));
		expect(await files()).toHaveLength(1);
	});

	it("names files by a hash of the book id, so no id becomes a path outside the directory", async () => {
		const store = diskCoverStore(dir);

		await store.put("se:../../../etc/passwd", cover(1, 0));
		await store.put("se:mary-shelley/frankenstein", cover(2, 0));

		const names = await files();
		expect(names).toHaveLength(2);
		for (const name of names) expect(name).toMatch(/^[0-9a-f]{64}\.cover$/);
		expect(await readdir(root)).toEqual(["covers"]);
		expect(await store.read("se:../../../etc/passwd")).toEqual(cover(1, 0));
	});

	it("evicts the oldest covers until a new one fits under the cap", async () => {
		const store = diskCoverStore(dir, 2 * ONE);
		await store.put("a", cover(1, 1));
		await store.put("b", cover(2, 2));

		await store.put("c", cover(3, 3));

		expect(await store.read("a")).toBeNull();
		expect(await store.read("b")).toEqual(cover(2, 2));
		expect(await store.read("c")).toEqual(cover(3, 3));
		expect(await files()).toHaveLength(2);
	});

	it("counts a touched cover as fetched again: the next eviction takes another one", async () => {
		const store = diskCoverStore(dir, 2 * ONE);
		await store.put("a", cover(1, 1));
		await store.put("b", cover(2, 2));

		await store.touch("a", new Date(Date.UTC(2026, 10, 1) + 3000));
		await store.put("c", cover(3, 4));

		expect(await store.read("b")).toBeNull();
		expect((await store.read("a"))?.fetchedAt).toEqual(new Date(Date.UTC(2026, 10, 1) + 3000));
	});

	it("replaces a cover at the cap without evicting another, since the old copy's bytes are freed", async () => {
		const store = diskCoverStore(dir, 2 * ONE);
		await store.put("a", cover(1, 1));
		await store.put("b", cover(2, 2));

		await store.put("a", cover(9, 3));

		expect(await store.read("a")).toEqual(cover(9, 3));
		expect(await store.read("b")).toEqual(cover(2, 2));
	});

	it("picks up the covers already on disk, oldest first, and clears a write a crash left behind", async () => {
		const first = diskCoverStore(dir, 2 * ONE);
		await first.put("b", cover(2, 2));
		await first.put("a", cover(1, 1));
		await writeFile(join(dir, "deadbeef.cover.1234.tmp"), "half a cov");
		const crashed = new Date(Date.now() - 60 * 60 * 1000);
		await utimes(join(dir, "deadbeef.cover.1234.tmp"), crashed, crashed);

		const restarted = diskCoverStore(dir, 2 * ONE);
		expect(await restarted.read("a")).toEqual(cover(1, 1));
		await restarted.put("c", cover(3, 3));

		expect(await restarted.read("a")).toBeNull();
		expect(await restarted.read("b")).toEqual(cover(2, 2));
		expect((await files()).filter((name) => name.endsWith(".tmp"))).toEqual([]);
	});

	it("drops a damaged file instead of serving it", async () => {
		const store = diskCoverStore(dir);
		await store.put("a", cover(1, 0));
		const [name] = await files();
		await writeFile(
			join(dir, name ?? ""),
			'{"coverUrl":"x","contentType":"image/jpeg","size":100}\nshort',
		);

		expect(await store.read("a")).toBeNull();
		expect(await files()).toEqual([]);
	});

	it("answers a cover it cannot read as a miss, so the upstream serves it instead", async () => {
		const store = diskCoverStore(dir);
		await store.put("a", cover(1, 0));
		const [name] = await files();
		await rm(join(dir, name ?? ""));
		await mkdir(join(dir, name ?? ""));

		expect(await store.read("a")).toBeNull();
	});

	it("evicts as many old covers as a big one needs", async () => {
		const store = diskCoverStore(dir, 3 * ONE);
		await store.put("a", cover(1, 1));
		await store.put("b", cover(2, 2));
		await store.put("c", cover(3, 3));

		// Header plus ONE + 100 bytes is exactly two small covers on disk.
		await store.put("d", cover(4, 4, ONE + 100));

		expect(await store.read("a")).toBeNull();
		expect(await store.read("b")).toBeNull();
		expect(await store.read("c")).toEqual(cover(3, 3));
		expect(await store.read("d")).toEqual(cover(4, 4, ONE + 100));
	});

	it("keeps its size total when an eviction drops a cover a touch is still marking", async () => {
		const store = diskCoverStore(dir, 2 * ONE);
		await store.put("a", cover(1, 1));
		await store.put("b", cover(2, 2));

		await Promise.all([
			store.touch("a", new Date(Date.UTC(2026, 10, 1) + 5000)),
			store.put("c", cover(3, 3)),
		]);
		await store.put("d", cover(4, 4));
		await store.put("e", cover(5, 5));

		expect(await files()).toHaveLength(2);
		expect(await store.read("d")).toEqual(cover(4, 4));
		expect(await store.read("e")).toEqual(cover(5, 5));
	});

	it("drops a file whose header names a type it never stores", async () => {
		const store = diskCoverStore(dir);
		await store.put("a", cover(1, 0));
		const [name] = await files();
		const body = "x".repeat(100);
		await writeFile(
			join(dir, name ?? ""),
			`${JSON.stringify({ coverUrl: URL_A, contentType: "text/html", size: 100 })}\n${body}`,
		);

		expect(await store.read("a")).toBeNull();
		expect(await files()).toEqual([]);
	});

	it("leaves a young temp file alone at start, since another instance may still be writing it", async () => {
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, "young.cover.1.tmp"), "half");
		await writeFile(join(dir, "old.cover.2.tmp"), "half");
		const old = new Date(Date.now() - 60 * 60 * 1000);
		await utimes(join(dir, "old.cover.2.tmp"), old, old);

		const store = diskCoverStore(dir);
		expect(await store.read("a")).toBeNull();

		expect(await files()).toEqual(["young.cover.1.tmp"]);
	});

	it("refuses a cover the whole cache could not hold", async () => {
		const store = diskCoverStore(dir, ONE - 1);

		await expect(store.put("a", cover(1, 0))).rejects.toThrow();
		expect(await files()).toEqual([]);
	});
});
