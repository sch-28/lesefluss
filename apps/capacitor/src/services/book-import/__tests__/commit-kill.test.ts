import { createHash } from "node:crypto";
import type { BookPayload } from "@lesefluss/book-import";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NewBook } from "../../db/schema";

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
}));
vi.mock("@capacitor/filesystem", () => ({ Directory: { Data: "DATA" }, Filesystem: {} }));

/** What survives a kill: the rows and the stored files, plus where the kill lands. */
const world = vi.hoisted(() => ({
	rows: new Map<string, NewBook>(),
	files: new Set<string>(),
	killAt: null as string | null,
	keepFails: false,
	insertFails: false,
	steps: [] as string[],
}));
/** A kill stops the app inside the step: nothing after it ever runs. */
const step = (name: string): Promise<void> => {
	world.steps.push(name);
	return world.killAt === name ? new Promise(() => {}) : Promise.resolve();
};
const sha = (bytes: ArrayBuffer) =>
	createHash("sha256").update(new Uint8Array(bytes)).digest("hex");

vi.mock("../../db/queries", () => ({
	queries: {
		addBookWithContent: vi.fn(async (row: NewBook) => {
			await step("insert");
			if (world.insertFails) throw new Error("SQLITE_FULL");
			world.rows.set(row.id, row);
		}),
		getBook: vi.fn(async (id: string) => {
			await step("read back");
			return world.rows.get(id);
		}),
		updateBook: vi.fn(async () => {}),
	},
}));
vi.mock("../../originals", () => ({
	platformBackend: () => ({}),
	sha256OfBytes: async (bytes: ArrayBuffer) => sha(bytes),
	keepOriginal: vi.fn(async (bytes: ArrayBuffer, ext: string) => {
		await step("keep file");
		if (world.keepFails) throw new Error("STORAGE_FULL");
		const filePath = `originals/${sha(bytes)}.${ext}`;
		world.files.add(filePath);
		return {
			filePath,
			sha256: sha(bytes),
			name: filePath,
			done: () => world.steps.push("hold lifted"),
		};
	}),
	keepClaimedOriginal: vi.fn(),
	releaseOriginal: vi.fn(async (filePath: string) => {
		world.files.delete(filePath);
	}),
}));
vi.mock("../../series-collections", () => ({
	applyImportSeriesChoice: vi.fn(async () => {}),
	scheduleCollectionReconcile: vi.fn(async () => {}),
}));
vi.mock("../../telemetry", () => ({ reportEvent: vi.fn(), errorMessage: String }));
vi.mock("../../blobs", () => ({
	blobBackend: () => ({}),
	hashImages: async (images: { key: string }[]) => ({
		blobs: images.map(() => ({ sha256: "f".repeat(64) })),
		shaOf: new Map(images.map(({ key }) => [key, "f".repeat(64)])),
	}),
	storeBookBlobs: () => step("store pictures"),
	releaseBlobs: vi.fn(async () => {}),
}));
vi.mock("../store-images", () => ({ storeBookImages: vi.fn(async () => 0) }));
vi.mock("../../page-maps", () => ({
	buildPageMapFor: vi.fn(async () => {
		await step("page map");
	}),
}));

const { commitBook } = await import("../commit");

const BYTES = new TextEncoder().encode("CBZ comic bytes").buffer as ArrayBuffer;
const comic: BookPayload = {
	title: "Saga",
	content: "",
	fileFormat: "cbz",
	pageCount: 12,
	pageLeads: ["one"],
	original: { bytes: BYTES, extension: "cbz" },
};

async function importUntilKilled(killAt: string | null): Promise<void> {
	world.killAt = killAt;
	const done = commitBook(comic, {}, undefined, { awaitBackgroundWork: true });
	if (killAt === null) await done;
	else await vi.waitUntil(() => world.steps.includes(killAt));
}

/** What a restart finds: no book, or one that opens because its file is there. */
function expectNothingHalfMade() {
	for (const row of world.rows.values()) {
		expect(row.filePath).toBeTruthy();
		expect(world.files.has(row.filePath ?? "")).toBe(true);
		expect(row.sourceSha256).toBe(sha(BYTES));
	}
}

beforeEach(() => {
	world.rows.clear();
	world.files.clear();
	world.killAt = null;
	world.keepFails = false;
	world.insertFails = false;
	world.steps = [];
});

describe("LESE-305: a page book import killed at any step", () => {
	it("keeps the file before the row is written", async () => {
		await importUntilKilled(null);
		expect(world.steps.slice(0, 3)).toEqual(["keep file", "insert", "hold lifted"]);
		expectNothingHalfMade();
		expect(world.rows.size).toBe(1);
	});

	it.each([
		"keep file",
		"insert",
		"read back",
		"page map",
	])("leaves the book absent or openable when killed at %s", async (killAt) => {
		await importUntilKilled(killAt);
		expect(world.steps).toContain(killAt);
		expectNothingHalfMade();
	});

	it("leaves only an unnamed file, for the sweep, when killed before the row was written", async () => {
		await importUntilKilled("insert");
		expect(world.rows.size).toBe(0);
		expect(world.files.size).toBe(1);
	});

	it("drops the kept file when the row could not be written", async () => {
		world.insertFails = true;
		await expect(commitBook(comic, {})).rejects.toThrow("SQLITE_FULL");
		expect(world.rows.size).toBe(0);
		expect(world.files.size).toBe(0);
	});

	it("still writes the file's fingerprint when the file could not be kept, so Add the file completes it", async () => {
		world.keepFails = true;
		const lost = vi.fn();
		await commitBook(comic, {}, undefined, { awaitBackgroundWork: true, onPageFileNotKept: lost });
		const [row] = world.rows.values();
		expect(row).toMatchObject({ filePath: null, sourceSha256: sha(BYTES) });
		expect(lost).toHaveBeenCalledExactlyOnceWith("Saga");
	});
});

describe("LESE-432.10: a book with pictures killed while they are stored", () => {
	const illustrated: BookPayload = {
		title: "Atlas",
		content: "one",
		fileFormat: "epub",
		markup: { version: 1, imageAnchors: [{ image: "a.png" }] } as unknown as BookPayload["markup"],
		images: [{ key: "a.png" }] as BookPayload["images"],
		imageAnchors: [{ key: "a.png", startByte: 0, alt: "" }],
		original: { bytes: BYTES, extension: "epub" },
	};

	it("already names its kept file, so the next open can repair from it", async () => {
		world.killAt = "store pictures";
		void commitBook(illustrated, {}, undefined, { awaitBackgroundWork: true });
		await vi.waitUntil(() => world.steps.includes("store pictures"));
		expect(world.steps).toEqual(["keep file", "insert", "hold lifted", "store pictures"]);
		expectNothingHalfMade();
		expect(world.rows.size).toBe(1);
	});
});
