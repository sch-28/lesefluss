import { COLLECTION_DESCRIPTION_MAX } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";
import type { BytesAnswer } from "../connector-http";
import { isBookFileName } from "../formats";
import type { ReadBytesOptions, StorageSource } from "../storage-source";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { SERIES_JSON_MAX_BYTES, fillDescriptionFromFolder, seriesDescriptionOf } = await import(
	"../series-json"
);
const { editCollection } = await import("../../db/queries/collections");

const encode = (text: string) => new TextEncoder().encode(text);
const seriesJson = (description: unknown) =>
	encode(
		JSON.stringify({
			version: "1.0.2",
			metadata: { type: "comicSeries", name: "Saga", description_text: description },
		}),
	);

const files: Record<string, Uint8Array> = {};
const read = vi.fn(async (href: string, { maxBytes }: ReadBytesOptions): Promise<BytesAnswer> => {
	const bytes = files[href];
	if (!bytes) throw new Error("SOURCE_NOT_FOUND");
	const overflow = maxBytes !== undefined && bytes.byteLength > maxBytes;
	return {
		status: 200,
		contentRange: null,
		bytes: overflow ? bytes.slice(0, maxBytes) : bytes,
		overflow,
		body: "",
	};
});

function sourceOf(kind: "s3" | "opds" = "s3"): StorageSource {
	return {
		kind,
		folderAt: (path: string) => (path === "/" ? "" : path),
		fileAt: (sourcePath: string, name: string) =>
			sourcePath.split("/").some((part) => part.startsWith("."))
				? null
				: { kind: "file", key: sourcePath, name, size: null, sourcePath, href: sourcePath },
		readBytes: read,
	} as unknown as StorageSource;
}

function insertCollection(id: string, description: string | null = null) {
	raw
		.prepare(
			"INSERT INTO collections (id, name, sort_order, description, created_at, updated_at) VALUES (?, ?, 0, ?, 1, 1)",
		)
		.run(id, id, description);
}

const descriptionOf = (id: string) =>
	(
		raw.prepare("SELECT description FROM collections WHERE id = ?").get(id) as {
			description: string | null;
		}
	).description;

beforeEach(() => {
	raw.exec("DELETE FROM collections");
	for (const key of Object.keys(files)) delete files[key];
	read.mockClear();
});

describe("series.json description (LESE-427)", () => {
	it("reads metadata.description_text as plain text, capped as a collection description", () => {
		expect(
			seriesDescriptionOf(seriesJson("<p>A space opera.</p><p>By Vaughan &amp; Staples.</p>")),
		).toBe("A space opera.\nBy Vaughan & Staples.");
		expect(seriesDescriptionOf(seriesJson("x".repeat(5000)))).toHaveLength(
			COLLECTION_DESCRIPTION_MAX,
		);
	});

	it("ignores a malformed, oversized or descriptionless file", () => {
		expect(seriesDescriptionOf(encode("{not json"))).toBeNull();
		expect(seriesDescriptionOf(encode("null"))).toBeNull();
		expect(seriesDescriptionOf(encode('{"metadata": "Saga"}'))).toBeNull();
		expect(seriesDescriptionOf(seriesJson(42))).toBeNull();
		expect(seriesDescriptionOf(seriesJson(null))).toBeNull();
		expect(seriesDescriptionOf(seriesJson("  <br/> "))).toBeNull();
		expect(seriesDescriptionOf(new Uint8Array(SERIES_JSON_MAX_BYTES + 1))).toBeNull();
	});

	it("is never a book", () => {
		expect(isBookFileName("series.json")).toBe(false);
	});

	it("fills an empty collection description from the folder's series.json", async () => {
		insertCollection("col-1");
		files["comics/saga/series.json"] = seriesJson("A space opera.");
		expect(await fillDescriptionFromFolder(sourceOf(), "comics/saga/", "col-1")).toBe(true);
		expect(descriptionOf("col-1")).toBe("A space opera.");
		expect(read).toHaveBeenCalledWith(
			"comics/saga/series.json",
			expect.objectContaining({ maxBytes: SERIES_JSON_MAX_BYTES }),
		);
	});

	it("reads series.json at the bucket root", async () => {
		insertCollection("col-1");
		files["series.json"] = seriesJson("Root series.");
		expect(await fillDescriptionFromFolder(sourceOf(), "/", "col-1")).toBe(true);
		expect(descriptionOf("col-1")).toBe("Root series.");
	});

	it("keeps a description the reader set, without reading the file", async () => {
		insertCollection("col-1");
		await editCollection("col-1", { description: "Mine." });
		files["comics/saga/series.json"] = seriesJson("A space opera.");
		expect(await fillDescriptionFromFolder(sourceOf(), "comics/saga/", "col-1")).toBe(false);
		expect(descriptionOf("col-1")).toBe("Mine.");
		expect(read).not.toHaveBeenCalled();
	});

	it("keeps a description the reader typed while the file was read", async () => {
		insertCollection("col-1");
		files["comics/saga/series.json"] = seriesJson("A space opera.");
		read.mockImplementationOnce(async (href) => {
			await editCollection("col-1", { description: "Typed meanwhile." });
			return { status: 200, contentRange: null, bytes: files[href], overflow: false, body: "" };
		});
		await fillDescriptionFromFolder(sourceOf(), "comics/saga/", "col-1");
		expect(descriptionOf("col-1")).toBe("Typed meanwhile.");
	});

	it("counts a blank description as empty", async () => {
		insertCollection("col-1", "  \n ");
		files["comics/saga/series.json"] = seriesJson("A space opera.");
		expect(await fillDescriptionFromFolder(sourceOf(), "comics/saga/", "col-1")).toBe(true);
		expect(descriptionOf("col-1")).toBe("A space opera.");
	});

	it("writes nothing when the check is stopped during the read", async () => {
		insertCollection("col-1");
		files["comics/saga/series.json"] = seriesJson("A space opera.");
		const stop = new AbortController();
		read.mockImplementationOnce(async (href) => {
			stop.abort();
			return { status: 200, contentRange: null, bytes: files[href], overflow: false, body: "" };
		});
		expect(await fillDescriptionFromFolder(sourceOf(), "comics/saga/", "col-1", stop.signal)).toBe(
			false,
		);
		expect(descriptionOf("col-1")).toBeNull();
	});

	it("leaves the collection as it was for a missing, malformed or oversized file", async () => {
		insertCollection("col-1");
		expect(await fillDescriptionFromFolder(sourceOf(), "comics/none/", "col-1")).toBe(false);
		files["comics/bad/series.json"] = encode("{ nope");
		expect(await fillDescriptionFromFolder(sourceOf(), "comics/bad/", "col-1")).toBe(false);
		files["comics/big/series.json"] = seriesJson("y".repeat(SERIES_JSON_MAX_BYTES));
		expect(await fillDescriptionFromFolder(sourceOf(), "comics/big/", "col-1")).toBe(false);
		expect(descriptionOf("col-1")).toBeNull();
	});

	it("reads only from a bucket, and never a dot folder", async () => {
		insertCollection("col-1");
		files["comics/saga/series.json"] = seriesJson("A space opera.");
		files["comics/.hidden/series.json"] = seriesJson("Hidden.");
		expect(await fillDescriptionFromFolder(sourceOf("opds"), "comics/saga/", "col-1")).toBe(false);
		expect(await fillDescriptionFromFolder(sourceOf(), "comics/.hidden/", "col-1")).toBe(false);
		expect(read).not.toHaveBeenCalled();
		expect(descriptionOf("col-1")).toBeNull();
	});
});
