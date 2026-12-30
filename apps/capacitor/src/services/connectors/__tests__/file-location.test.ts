import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSha256 } from "../../originals/paths";

const FILE = new Uint8Array(200_000).map((_, i) => i % 251);
const sha = (bytes: Uint8Array) => {
	const hasher = createSha256();
	hasher.update(bytes);
	return hasher.hex();
};

const state = vi.hoisted(() => ({
	book: null as Record<string, unknown> | null,
	stopped: [] as string[],
	forgotten: [] as string[],
	onServer: [] as string[],
	storedMeanwhile: false,
	dropped: [] as string[],
	isConnected: true,
}));

vi.mock("../secrets", async (importOriginal) => ({
	...(await importOriginal<typeof import("../secrets")>()),
	loadConnectorConfig: async () =>
		state.isConnected
			? {
					kind: "s3" as const,
					endpoint: "https://s3.example.com",
					region: "auto",
					bucket: "b",
					prefix: "",
					pathStyle: true,
					accessKeyId: "AKIDEXAMPLE",
					secretAccessKey: "secretsecretsecret",
					plainHttpConfirmed: false,
				}
			: null,
}));
vi.mock("../../db/queries/books", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../db/queries/books")>()),
	getBook: async () => state.book,
}));
vi.mock("../../sync/synced-files", () => ({
	getSyncedFiles: async () => ({
		files: state.onServer.map((sha256) => ({ sha256, bytes: 1 })),
		usedBytes: 0,
		quotaBytes: 0,
	}),
	dropReservation: async (sha256: string) => {
		if (state.storedMeanwhile) return "stored";
		state.dropped.push(sha256);
		return "dropped";
	},
	stopSyncingFile: async (sha256: string) => {
		state.stopped.push(sha256);
	},
}));
vi.mock("../../sync/original-upload", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../sync/original-upload")>()),
	forgetOriginalUpload: async (id: string) => {
		state.forgotten.push(id);
	},
}));

const { hasOwnFile, moveToYourStorage, stopBeforeStored, storedPlaceOf } = await import(
	"../file-location"
);

const methods: string[] = [];

beforeEach(() => {
	methods.length = 0;
	state.stopped = [];
	state.forgotten = [];
	state.onServer = [];
	state.storedMeanwhile = false;
	state.dropped = [];
	state.isConnected = true;
	state.book = {
		id: "b1",
		title: "A",
		positionUnit: "page",
		deleted: false,
		sourceConnectorId: "c1",
		sourcePath: "comics/a.cbz",
		sourceSha256: sha(FILE),
	};
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_url: string, init?: RequestInit) => {
			methods.push(init?.method ?? "GET");
			const range = new Headers(init?.headers).get("range") ?? "bytes=0-";
			const [from, to] = range.slice(6).split("-").map(Number);
			const end = Math.min(to, FILE.byteLength - 1);
			return new Response(FILE.slice(from, end + 1), {
				status: 206,
				headers: { "content-range": `bytes ${from}-${end}/${FILE.byteLength}` },
			});
		}),
	);
});

afterEach(() => vi.unstubAllGlobals());

describe("File location (LESE-270.5)", () => {
	it("says where the file is kept, Lesefluss cloud first", () => {
		const book = { filePath: null };
		expect(storedPlaceOf({ book, isInCloud: true, placeConnectionId: "c1" })).toEqual({
			kind: "cloud",
		});
		expect(storedPlaceOf({ book, isInCloud: false, placeConnectionId: "c1" })).toEqual({
			kind: "storage",
			connectionId: "c1",
		});
		expect(
			storedPlaceOf({ book: { filePath: "x.pdf" }, isInCloud: false, placeConnectionId: null }),
		).toEqual({ kind: "device" });
		expect(storedPlaceOf({ book, isInCloud: false, placeConnectionId: null })).toEqual({
			kind: "elsewhere",
		});
	});

	it("gives every own page book a file to place, never a text book or a copy (LESE-397.2)", () => {
		const own = { positionUnit: "page" as const, isCopy: false, deleted: false };
		expect(hasOwnFile(own)).toBe(true);
		expect(hasOwnFile({ ...own, isCopy: true })).toBe(false);
		expect(hasOwnFile({ ...own, deleted: true })).toBe(false);
		expect(hasOwnFile({ ...own, positionUnit: "word" as const })).toBe(false);
	});

	it("gives a text book imported from a file its original to place, never a pasted text (LESE-397.6)", () => {
		const text = {
			positionUnit: "word" as const,
			isCopy: false,
			deleted: false,
			sourceSha256: "a".repeat(64),
			originalFormat: "epub",
		};
		expect(hasOwnFile(text)).toBe(true);
		expect(hasOwnFile({ ...text, originalFormat: "TXT" })).toBe(true);
		expect(hasOwnFile({ ...text, originalFormat: null })).toBe(false);
		expect(hasOwnFile({ ...text, sourceSha256: null })).toBe(false);
		expect(hasOwnFile({ ...text, isCopy: true })).toBe(false);
	});

	it("frees the synced copy only once the file in your storage is the same file", async () => {
		expect(await moveToYourStorage("b1")).toBe("moved");
		expect(state.forgotten).toEqual(["b1"]);
		expect(state.stopped).toEqual([sha(FILE)]);
		expect(new Set(methods)).toEqual(new Set(["GET"]));
	});

	it("keeps the synced copy on a device without the connection: it can't check the file (d-1)", async () => {
		state.isConnected = false;
		await expect(moveToYourStorage("b1")).rejects.toThrow("SOURCE_NOT_SET_UP");
		expect(state.stopped).toEqual([]);
		expect(state.forgotten).toEqual([]);
		expect(methods).toEqual([]);
	});

	it("keeps the synced copy when the file in your storage changed", async () => {
		state.book = { ...state.book, sourceSha256: "0".repeat(64) };
		expect(await moveToYourStorage("b1")).toBe("different");
		expect(state.stopped).toEqual([]);
		expect(state.forgotten).toEqual([]);
	});

	it("keeps the synced copy when the file can't be read in parts", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response(FILE, { status: 200 })),
		);
		await expect(moveToYourStorage("b1")).rejects.toThrow("SOURCE_NO_RANGES");
		expect(state.stopped).toEqual([]);
	});

	it("keeps the synced copy when the read is cancelled", async () => {
		const controller = new AbortController();
		await expect(
			moveToYourStorage("b1", {
				signal: controller.signal,
				onBytes: () => controller.abort(),
			}),
		).rejects.toThrow();
		expect(state.stopped).toEqual([]);
	});
});

describe("Your storage chosen before the copy is stored", () => {
	it("stops the upload and frees its reservation", async () => {
		expect(await stopBeforeStored("b1", "aa")).toBe("stopped");
		expect(state.forgotten).toEqual(["b1"]);
		expect(state.dropped).toEqual(["aa"]);
		expect(state.stopped).toEqual([]);
	});

	it("keeps a copy the server stored after the list was read", async () => {
		state.storedMeanwhile = true;
		expect(await stopBeforeStored("b1", "aa")).toBe("stored");
		expect(state.stopped).toEqual([]);
	});

	it("removes nothing once the server holds the file: only the checked move may", async () => {
		state.onServer = ["aa"];
		expect(await stopBeforeStored("b1", "aa")).toBe("stored");
		expect(state.stopped).toEqual([]);
		expect(state.dropped).toEqual([]);
	});
});
