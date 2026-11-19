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

const { createNativeSink, createWebSink } = await import("../sinks");

beforeEach(() => {
	fs.writes = [];
	fs.deleted = [];
	fs.cached = [];
	share.mockClear();
	download.mockClear();
});

const decode = (b64: string) => Buffer.from(b64, "base64");

describe("native sink", () => {
	it("writes the zip into the cache in base64 pieces that decode back to the same bytes", async () => {
		const sink = createNativeSink("lesefluss-backup-2026-11-19.zip");
		const bytes = new Uint8Array(7 * 1024 * 1024 + 5).map((_, i) => i % 251);
		for (let at = 0; at < bytes.length; at += 1_000_003) {
			await sink.write(bytes.subarray(at, at + 1_000_003));
		}
		await sink.close();
		expect(fs.writes.map((w) => w.kind)).toEqual(["write", "append", "append"]);
		expect(fs.writes.every((w) => w.directory === "CACHE")).toBe(true);
		// Interior padding would corrupt the file once the pieces are concatenated.
		for (const w of fs.writes.slice(0, -1)) expect(w.data).not.toContain("=");
		expect(Buffer.concat(fs.writes.map((w) => decode(w.data))).equals(bytes)).toBe(true);

		expect(await sink.deliver()).toBe(true);
		expect(share).toHaveBeenCalledWith({
			files: ["file:///cache/lesefluss-backup-2026-11-19.zip"],
			dialogTitle: "Save backup",
		});
	});

	it("writes a small zip in one piece and reports a dismissed share sheet", async () => {
		const sink = createNativeSink("b.zip");
		await sink.write(new Uint8Array([1, 2]));
		await sink.close();
		expect(fs.writes).toHaveLength(1);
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
		await sink.write(new Uint8Array([1]));
		expect(fs.deleted).toEqual([]);
		await sink.close();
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
	it("downloads one zip blob holding every chunk in order", async () => {
		const sink = createWebSink("b.zip");
		await sink.write(new Uint8Array([1, 2]));
		await sink.write(new Uint8Array(9 * 1024 * 1024));
		await sink.write(new Uint8Array([3]));
		await sink.close();
		expect(await sink.deliver()).toBe(true);
		const [blob, name, mime] = download.mock.calls[0] as [Blob, string, string];
		expect(name).toBe("b.zip");
		expect(mime).toBe("application/zip");
		expect(blob.type).toBe("application/zip");
		const out = new Uint8Array(await blob.arrayBuffer());
		expect(out.length).toBe(9 * 1024 * 1024 + 3);
		expect([out[0], out[1], out.at(-1)]).toEqual([1, 2, 3]);
	});
});
