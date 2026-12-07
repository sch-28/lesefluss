import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "@/test/book-fixture";
import type { Book } from "../../db/schema";

const state = vi.hoisted(() => ({
	sizes: {} as Record<string, number | null>,
	freeBytes: null as number | null,
	kept: [] as string[],
	freed: [] as string[],
	outcome: {} as Record<string, "attached" | "different" | "gone" | Error>,
	blocks: {} as Record<string, "cbr" | "too-large" | "no-ranges" | Error>,
	/** Called while a book downloads, to act mid-run. */
	during: null as ((bookId: string) => void) | null,
}));

vi.mock("../storage-import", () => ({
	storageSourceFor: async () => ({
		kind: "s3",
		fileAt: (sourcePath: string, name: string) => ({ sourcePath, name, href: sourcePath }),
		sizeOf: async (file: { sourcePath: string }) => state.sizes[file.sourcePath] ?? null,
	}),
}));
vi.mock("../streamed-book", async (original) => ({
	...(await original<typeof import("../streamed-book")>()),
	keepBookOffline: vi.fn(async (book: Book, { signal }: { signal?: AbortSignal }) => {
		state.during?.(book.id);
		if (signal?.aborted) throw new Error("CANCELLED");
		const outcome = state.outcome[book.id] ?? "attached";
		if (outcome instanceof Error) throw outcome;
		if (outcome === "attached") state.kept.push(book.id);
		return outcome;
	}),
	streamBlockOf: vi.fn(async (book: Book) => {
		const block = state.blocks[book.id];
		if (block instanceof Error) throw block;
		return block ?? null;
	}),
	stopKeepingOffline: vi.fn(async (id: string) => {
		if (id === "broken") throw new Error("nope");
		state.freed.push(id);
	}),
}));
vi.mock("../../originals", () => ({ platformBackend: () => ({}) }));
vi.mock("../../originals/stream", () => ({ freeBytes: async () => state.freeBytes }));

const { collectionOfflineSplit, keepCollectionOffline, StreamCheckFailed, streamCollectionAgain } =
	await import("../collection-offline");

const comic = (id: string, extra: Partial<Book> = {}) =>
	makeBook({
		id,
		title: id,
		positionUnit: "page",
		sourceConnectorId: "c1",
		sourcePath: `comics/${id}.cbz`,
		filePath: null,
		...extra,
	});

const describeError = (err: unknown) => (err instanceof Error ? err.message : String(err));

beforeEach(() => {
	state.sizes = {};
	state.freeBytes = null;
	state.kept = [];
	state.freed = [];
	state.outcome = {};
	state.blocks = {};
	state.during = null;
});

describe("a collection from the user's storage, all at once (LESE-362)", () => {
	it("tells its streamed books from the kept ones, only for a connection set up here", () => {
		const books = [
			comic("a"),
			comic("b", { filePath: "originals/b.cbz" }),
			comic("other", { sourceConnectorId: "c2" }),
			makeBook({ id: "text" }),
		];
		const here = [
			{ id: "c1", connectedHere: true },
			{ id: "c2", connectedHere: false },
		];
		const split = collectionOfflineSplit(books, here);
		expect(split.streamed.map((b) => b.id)).toEqual(["a"]);
		expect(split.kept.map((b) => b.id)).toEqual(["b"]);
		expect(collectionOfflineSplit(books, undefined)).toEqual({ streamed: [], kept: [] });
	});

	it("Download all keeps every book in turn with progress, and lists the ones that failed", async () => {
		state.outcome = { b: new Error("SOURCE_NOT_FOUND"), c: "different" };
		const progress: string[] = [];
		const result = await keepCollectionOffline([comic("a"), comic("b"), comic("c"), comic("d")], {
			describeError,
			onProgress: (p) => progress.push(`${p.done}/${p.total}:${p.current}`),
		});
		expect(state.kept).toEqual(["a", "d"]);
		expect(result.succeeded).toBe(2);
		expect(result.cancelled).toBe(false);
		expect(result.failures.map((f) => [f.item.id, f.reason])).toEqual([
			["b", "SOURCE_NOT_FOUND"],
			["c", "KEEP_DIFFERENT"],
		]);
		expect(progress).toEqual(["0/4:a", "1/4:b", "2/4:c", "3/4:d", "4/4:"]);
	});

	it("Download all checks the free space for all the files before the first download", async () => {
		state.sizes = { "comics/a.cbz": 600, "comics/b.cbz": 600 };
		state.freeBytes = 1000;
		await expect(
			keepCollectionOffline([comic("a"), comic("b")], { describeError }),
		).rejects.toThrow("STORAGE_FULL");
		expect(state.kept).toEqual([]);
		state.freeBytes = 1200;
		await keepCollectionOffline([comic("a"), comic("b")], { describeError });
		expect(state.kept).toEqual(["a", "b"]);
	});

	it("Download all shows the total before the first download, and a no stops it", async () => {
		state.sizes = { "comics/a.cbz": 600, "comics/b.cbz": 400 };
		const seen: unknown[] = [];
		const declined = await keepCollectionOffline([comic("a"), comic("b")], {
			describeError,
			confirmSize: async (total) => {
				seen.push(total);
				expect(state.kept).toEqual([]);
				return false;
			},
		});
		expect(seen).toEqual([{ bytes: 1000, isPartial: false }]);
		expect(state.kept).toEqual([]);
		expect(declined).toEqual({ succeeded: 0, failures: [], cancelled: true });
		const agreed = await keepCollectionOffline([comic("a"), comic("b")], {
			describeError,
			confirmSize: async () => true,
		});
		expect(state.kept).toEqual(["a", "b"]);
		expect(agreed.succeeded).toBe(2);
	});

	it("Cancel stops after the book in flight, which is not listed as failed", async () => {
		const controller = new AbortController();
		state.during = (id) => {
			if (id === "b") controller.abort();
		};
		const result = await keepCollectionOffline([comic("a"), comic("b"), comic("c")], {
			signal: controller.signal,
			describeError,
		});
		expect(state.kept).toEqual(["a"]);
		expect(result).toMatchObject({ succeeded: 1, failures: [], cancelled: true });
	});

	it("Stream all frees every kept book and lists one that could not be freed", async () => {
		const result = await streamCollectionAgain(
			[comic("a"), comic("broken"), comic("c")].map((b) => ({ ...b, filePath: "x" })),
			{ describeError },
		);
		expect(state.freed).toEqual(["a", "c"]);
		expect(result.failures.map((f) => f.item.id)).toEqual(["broken"]);
	});

	it("Stream all keeps the books that can't stream and says why (LESE-391)", async () => {
		state.blocks = { rar: "cbr", huge: "too-large", offline: new Error("SOURCE_UNREACHABLE") };
		const result = await streamCollectionAgain(
			[comic("a"), comic("rar"), comic("huge"), comic("offline")].map((b) => ({
				...b,
				filePath: "x",
			})),
			{ describeError },
		);
		expect(state.freed).toEqual(["a"]);
		expect(result.succeeded).toBe(1);
		expect(result.stayed.map((s) => [s.item.id, s.why])).toEqual([
			["rar", "cbr"],
			["huge", "too-large"],
		]);
		expect(result.failures.map((f) => [f.item.id, f.reason])).toEqual([
			["offline", "STREAM_CHECK_FAILED"],
		]);
	});

	it("keeps why the storage could not be asked with the failure (LESE-395)", async () => {
		state.blocks = { gone: new Error("SOURCE_NOT_FOUND") };
		const whys: string[] = [];
		await streamCollectionAgain([{ ...comic("gone"), filePath: "x" }], {
			describeError: (err) => {
				whys.push(err instanceof StreamCheckFailed ? err.why : "");
				return "x";
			},
		});
		expect(whys).toEqual(["SOURCE_NOT_FOUND"]);
	});
});
