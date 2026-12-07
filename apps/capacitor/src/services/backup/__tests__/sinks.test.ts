// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const fs = vi.hoisted(() => ({
	writes: [] as { kind: "write" | "append"; data: string; path: string; directory: string }[],
	deleted: [] as string[],
	cached: [] as string[],
}));
vi.mock("@capacitor/filesystem", () => ({
	Directory: { Cache: "CACHE" },
	Filesystem: {
		writeFile: vi.fn(async (o: { data: string; path: string; directory: string }) => {
			fs.writes.push({ kind: "write", ...o });
		}),
		appendFile: vi.fn(async (o: { data: string; path: string; directory: string }) => {
			fs.writes.push({ kind: "append", ...o });
		}),
		deleteFile: vi.fn(async (o: { path: string }) => {
			fs.deleted.push(o.path);
		}),
		readdir: vi.fn(async () => ({ files: fs.cached.map((name) => ({ name })) })),
		getUri: vi.fn(async (o: { path: string }) => ({ uri: `file:///cache/${o.path}` })),
	},
}));
const share = vi.hoisted(() => vi.fn(async (_o: unknown) => ({})));
vi.mock("@capacitor/share", () => ({ Share: { share } }));
const download = vi.hoisted(() => vi.fn());
vi.mock("../../export", () => ({ downloadBlob: download }));

const { createNativeSink, createWebSink, removeStoredWebBackups } = await import("../sinks");

beforeEach(() => {
	fs.writes = [];
	fs.deleted = [];
	fs.cached = [];
	share.mockClear();
	download.mockClear();
});

describe("native sink", () => {
	it("writes the first piece, appends the rest and shares the cache file", async () => {
		const sink = createNativeSink("lesefluss-backup-2026-11-19.zip");
		expect(sink.format).toBe("base64");
		await sink.append(["AAAA", "BBBB"]);
		await sink.append([]);
		await sink.append(["CC=="]);
		await sink.close(undefined);
		expect(fs.writes.map((w) => [w.kind, w.data])).toEqual([
			["write", "AAAA"],
			["append", "BBBB"],
			["append", "CC=="],
		]);
		expect(fs.writes.every((w) => w.directory === "CACHE")).toBe(true);

		expect(await sink.deliver()).toBe(true);
		expect(share).toHaveBeenCalledWith({
			files: ["file:///cache/lesefluss-backup-2026-11-19.zip"],
			dialogTitle: "Save backup",
		});
	});

	it("reports a dismissed share sheet", async () => {
		const sink = createNativeSink("b.zip");
		await sink.append(["AA=="]);
		share.mockRejectedValueOnce(new Error("Share canceled"));
		expect(await sink.deliver()).toBe(false);
	});

	it("clears earlier backups from the cache before writing a new one", async () => {
		fs.cached = [
			"lesefluss-backup-2026-11-01.zip",
			"highlights.md",
			"lesefluss-backup-2026-11-19.zip",
		];
		const sink = createNativeSink("lesefluss-backup-2026-11-19.zip");
		expect(fs.deleted).toEqual([]);
		await sink.append(["AA=="]);
		expect(fs.deleted).toEqual([
			"lesefluss-backup-2026-11-01.zip",
			"lesefluss-backup-2026-11-19.zip",
		]);
		expect(fs.writes).toHaveLength(1);
	});

	it("deletes the partial file on discard", async () => {
		const sink = createNativeSink("b.zip");
		await sink.discard();
		expect(fs.deleted).toEqual(["b.zip"]);
	});
});

describe("web sink", () => {
	it("downloads the finished archive file as a zip", async () => {
		const sink = createWebSink("b.zip");
		expect(sink.format).toBe("file");
		await sink.close(new Blob([new Uint8Array([1, 2, 3])]));
		expect(await sink.deliver()).toBe(true);
		const [blob, name, mime] = download.mock.calls[0] as [Blob, string, string];
		expect(name).toBe("b.zip");
		expect(mime).toBe("application/zip");
		expect(blob.type).toBe("application/zip");
		expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3]);
	});

	it("has nothing to deliver after a discard", async () => {
		const sink = createWebSink("b.zip");
		await sink.close(new Blob([new Uint8Array([1])]));
		await sink.discard();
		await expect(sink.deliver()).rejects.toThrow("not finished");
	});

	it("drops the stored zips at the next app start, leaving the rest of the app's folder", async () => {
		const removed: [string, unknown][] = [];
		const appDir = {
			removeEntry: async (name: string, options: unknown) => {
				removed.push([name, options]);
			},
		};
		vi.stubGlobal("navigator", {
			storage: { getDirectory: async () => ({ getDirectoryHandle: async () => appDir }) },
		});
		try {
			await removeStoredWebBackups();
		} finally {
			vi.unstubAllGlobals();
		}
		expect(removed).toEqual([["backups", { recursive: true }]]);
	});

	it("starts fine when there is no stored backup", async () => {
		const missing = Object.assign(new Error("gone"), { name: "NotFoundError" });
		vi.stubGlobal("navigator", {
			storage: {
				getDirectory: async () => ({
					getDirectoryHandle: async () => {
						throw missing;
					},
				}),
			},
		});
		try {
			await expect(removeStoredWebBackups()).resolves.toBeUndefined();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
