// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PianoPiece } from "../pieces";

let isNative = false;
vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => isNative, getPlatform: () => "web" },
	registerPlugin: () => ({}),
}));
vi.mock("@capacitor/filesystem", () => ({
	Directory: { Data: "DATA" },
	Filesystem: { stat: async ({ path }: { path: string }) => ({ size: path.length }) },
}));
const { musicStore, readPieceRange } = await import("../music-store");
const { musicDirectory, removeMusicDirectory } = await import("../../db/driver/web/opfs-layout");

const notFound = () => new DOMException("missing", "NotFoundError");

class FakeFile {
	constructor(readonly bytes: Uint8Array) {}
	createWritable() {}
	move() {}
	async getFile() {
		return new Blob([this.bytes as BlobPart]);
	}
}
class FakeDirectory {
	children = new Map<string, FakeFile | FakeDirectory>();
	async getDirectoryHandle(name: string, { create = false } = {}) {
		if (!this.children.has(name) && create) this.children.set(name, new FakeDirectory());
		const child = this.children.get(name);
		if (!child) throw notFound();
		return child;
	}
	async getFileHandle(name: string) {
		const child = this.children.get(name);
		if (!child) throw notFound();
		return child;
	}
	async removeEntry(name: string) {
		if (!this.children.delete(name)) throw notFound();
	}
}

const piece = { id: "aria", hash: "ab", bytes: 5 } as PianoPiece;
let opfs: FakeDirectory;
beforeEach(() => {
	isNative = false;
	opfs = new FakeDirectory();
	vi.stubGlobal("navigator", { storage: { getDirectory: async () => opfs } });
	vi.stubGlobal("FileSystemFileHandle", FakeFile);
});
afterEach(() => vi.unstubAllGlobals());

describe("the music store", () => {
	it("reads a segment of a stored piece by its byte range", async () => {
		const dir = (await musicDirectory(true)) as unknown as FakeDirectory;
		dir.children.set("ab.mp3", new FakeFile(new Uint8Array([1, 2, 3, 4, 5])));
		expect(await musicStore()?.has("ab.mp3", 5)).toBe(true);
		expect([...(await readPieceRange(piece, 1, 3))]).toEqual([2, 3, 4]);
	});

	it("has no piece, and rejects a read, when the browser took the files", async () => {
		expect(await musicStore()?.has("ab.mp3", 5)).toBe(false);
		await expect(readPieceRange(piece, 0, 1)).rejects.toThrow();
	});

	it.each(["createWritable", "move"])("is null where files have no %s", (missing) => {
		class Partial {}
		for (const name of ["createWritable", "move"])
			if (name !== missing) Object.assign(Partial.prototype, { [name]: () => {} });
		vi.stubGlobal("FileSystemFileHandle", Partial);
		expect(musicStore()).toBeNull();
	});

	it("is null without OPFS", async () => {
		vi.stubGlobal("navigator", {});
		expect(musicStore()).toBeNull();
		await expect(readPieceRange(piece, 0, 1)).rejects.toThrow("no music store");
	});

	it("keeps the files under music/ on Android", async () => {
		isNative = true;
		expect(await musicStore()?.has("ab.mp3", "music/ab.mp3".length)).toBe(true);
	});

	it("removes only the music directory, and nothing when there is none", async () => {
		await removeMusicDirectory();
		await musicDirectory(true);
		const root = (await opfs.getDirectoryHandle("lesefluss")) as FakeDirectory;
		await root.getDirectoryHandle("dictionaries", { create: true });
		await removeMusicDirectory();
		expect([...root.children.keys()]).toEqual(["dictionaries"]);
	});
});
