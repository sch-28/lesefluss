import { beforeEach, describe, expect, it, vi } from "vitest";

const { copyNative, copyFile, readNativeFile, readWebFile } = vi.hoisted(() => ({
	copyNative: vi.fn(async () => ({ name: "n" })),
	copyFile: vi.fn(async () => ({ name: "w" })),
	readNativeFile: vi.fn(async () => new ArrayBuffer(1)),
	readWebFile: vi.fn(async () => new ArrayBuffer(2)),
}));
vi.mock("../../../originals/stream", () => ({ copyNative, copyFile }));
vi.mock("../read-file", () => ({ readNativeFile, readWebFile }));
vi.mock("@capacitor/core", () => ({ registerPlugin: () => ({}) }));

import { pickedFromShared } from "../share-intent";
import { pickedFromWebFile, takeSharedWebFiles } from "../web-share";

beforeEach(() => vi.clearAllMocks());

describe("a file shared on Android", () => {
	it("is read and copied from its cache copy, with the name and size the plugin gave", async () => {
		const picked = pickedFromShared({
			path: "/cache/share-intent/a.cbz",
			fileName: "One Piece 1.cbz",
			mimeType: "application/zip",
			size: 42,
		});
		expect(picked).toMatchObject({
			name: "One Piece 1.cbz",
			mimeType: "application/zip",
			size: 42,
		});
		await picked.readWhole();
		await picked.copyInto({} as never, {});
		expect(readNativeFile).toHaveBeenCalledWith("/cache/share-intent/a.cbz");
		expect(copyNative).toHaveBeenCalledWith("/cache/share-intent/a.cbz", {}, {});
	});

	it("past the native cap fails as too large", () => {
		expect(() => pickedFromShared({ tooLarge: true, fileName: "huge.cbz" })).toThrow(
			"FILE_TOO_LARGE",
		);
	});
});

describe("a file shared to the web app", () => {
	it("reads and copies the File itself", async () => {
		const file = new File(["abc"], "book.epub", { type: "application/epub+zip" });
		const picked = pickedFromWebFile(file);
		expect(picked).toMatchObject({ name: "book.epub", mimeType: "application/epub+zip", size: 3 });
		await picked.readWhole();
		await picked.copyInto({} as never, {});
		expect(readWebFile).toHaveBeenCalledWith(file);
		expect(copyFile).toHaveBeenCalledWith(file, {}, {});
	});

	it("is taken from the service worker's cache once, with its name and type", async () => {
		const entries = new Map<string, Response>([
			[
				"https://x/app/share-target/0",
				new Response("abc", {
					headers: {
						"x-file-name": encodeURIComponent("Bände 1.epub"),
						"x-file-type": encodeURIComponent("application/epub+zip"),
					},
				}),
			],
			["https://x/app/share-target/1", new Response("nameless")],
		]);
		const stores = new Map([["lesefluss-share", entries]]);
		vi.stubGlobal("caches", {
			has: async (name: string) => stores.has(name),
			open: async (name: string) => ({
				keys: async () => [...(stores.get(name)?.keys() ?? [])].map((url) => ({ url })),
				match: async (req: { url: string }) => stores.get(name)?.get(req.url),
			}),
			delete: async (name: string) => stores.delete(name),
		});

		const files = await takeSharedWebFiles();
		expect(files.map((f) => [f.name, f.type, f.size])).toEqual([
			["Bände 1.epub", "application/epub+zip", 3],
		]);
		expect(await takeSharedWebFiles()).toEqual([]);
		vi.unstubAllGlobals();
	});
});
