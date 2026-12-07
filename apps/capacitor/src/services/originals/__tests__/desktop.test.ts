// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopOriginals } from "../../desktop";

const bridge = vi.hoisted(() => ({
	current: null as null | { originals: Partial<DesktopOriginals> },
}));
vi.mock("../../desktop", () => ({ getDesktopBridge: () => bridge.current }));
vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
	registerPlugin: () => ({}),
}));

import { desktopBackend, originalUrl } from "../desktop";
import { COPY_MAX_BYTES, copyFile, freeBytes } from "../stream";

const NAME = `${"a".repeat(64)}.cbz`;
const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);

function rangeResponse(bytes: Uint8Array<ArrayBuffer>, offset: number, size: number): Response {
	return new Response(bytes, {
		status: 206,
		headers: { "Content-Range": `bytes ${offset}-${offset + bytes.byteLength - 1}/${size}` },
	});
}

beforeEach(() => {
	bridge.current = null;
	fetchMock.mockReset();
});

describe("desktopBackend", () => {
	it("reads a range over original:// and checks the answer names it", async () => {
		bridge.current = { originals: { size: async () => 1000 } };
		fetchMock.mockResolvedValueOnce(rangeResponse(new Uint8Array([7, 8, 9]), 500, 1000));
		const source = await desktopBackend.open(NAME);
		expect(source.size).toBe(1000);
		expect(Array.from(await source.read(500, 3))).toEqual([7, 8, 9]);
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe(originalUrl(NAME));
		expect(new Headers(init?.headers).get("Range")).toBe("bytes=500-502");

		fetchMock.mockResolvedValueOnce(rangeResponse(new Uint8Array([1, 2, 3]), 0, 1000));
		await expect(source.read(500, 3)).rejects.toThrow();
	});

	it("writes in pieces the main process accepts, then commits", async () => {
		const appended: number[] = [];
		const commit = vi.fn(async () => {});
		bridge.current = {
			originals: {
				begin: async () => "incoming-x.part",
				append: async (_part, bytes) => void appended.push(bytes.byteLength),
				commit,
				abort: vi.fn(async () => {}),
			},
		};
		await desktopBackend.write(NAME, new ArrayBuffer(20 * 1024 * 1024));
		expect(appended).toEqual([8 * 1024 * 1024, 8 * 1024 * 1024, 4 * 1024 * 1024]);
		expect(commit).toHaveBeenCalledWith("incoming-x.part", NAME);
	});

	it("aborts the part when a write fails", async () => {
		const abort = vi.fn(async () => {});
		bridge.current = {
			originals: {
				begin: async () => "incoming-x.part",
				append: async () => {
					throw new Error("disk");
				},
				abort,
			},
		};
		await expect(desktopBackend.write(NAME, new ArrayBuffer(4))).rejects.toThrow("disk");
		expect(abort).toHaveBeenCalledWith("incoming-x.part");
	});

	it("needs the bridge", async () => {
		await expect(desktopBackend.has(NAME)).rejects.toThrow("PAGE_FILES_UNSUPPORTED");
	});
});

describe("copyFile on the desktop", () => {
	type Progress = (p: { id: string; bytes: number }) => void;

	function shellWith(importFile: DesktopOriginals["importFile"]) {
		let progress: Progress = () => {};
		const originals = {
			importFile: vi.fn(importFile),
			cancelImport: vi.fn(async () => {}),
			onImportProgress: (handler: Progress) => {
				progress = handler;
				return () => {
					progress = () => {};
				};
			},
		};
		bridge.current = { originals };
		return { originals, progress: (p: Parameters<Progress>[0]) => progress(p) };
	}

	const backend = { rename: vi.fn(async () => {}), remove: vi.fn(async () => {}) };
	const file = new File([new Uint8Array(10)], "big.cbz");

	beforeEach(() => {
		backend.rename.mockClear();
		backend.remove.mockClear();
	});

	it("lets the main process copy the file, reporting only its own progress", async () => {
		const seen: number[] = [];
		const shell = shellWith(async (_file, id) => {
			shell.progress({ id: "someone-else", bytes: 99 });
			shell.progress({ id, bytes: 5 });
			return { part: "incoming-p.part", sha256: "f".repeat(64), size: 10 };
		});
		const part = await copyFile(file, backend as never, { onBytes: (n) => seen.push(n) });
		expect(shell.originals.importFile).toHaveBeenCalledWith(
			file,
			expect.any(String),
			COPY_MAX_BYTES,
		);
		expect(seen).toEqual([5]);
		expect(part).toMatchObject({ sha256: "f".repeat(64), size: 10 });
		await part.commit(NAME);
		expect(backend.rename).toHaveBeenCalledWith("incoming-p.part", NAME);
		await part.discard();
		expect(backend.remove).toHaveBeenCalledWith("incoming-p.part");
	});

	it("cancels the main process's copy on abort", async () => {
		const controller = new AbortController();
		const shell = shellWith(async () => {
			controller.abort();
			throw new Error("Error invoking remote method 'originals:import': Error: CANCELLED");
		});
		await expect(copyFile(file, backend as never, { signal: controller.signal })).rejects.toThrow(
			"CANCELLED",
		);
		expect(shell.originals.cancelImport).toHaveBeenCalled();
	});

	it("drops a part that arrives after the cancel", async () => {
		const controller = new AbortController();
		shellWith(async () => {
			controller.abort();
			return { part: "incoming-late.part", sha256: "f".repeat(64), size: 10 };
		});
		await expect(copyFile(file, backend as never, { signal: controller.signal })).rejects.toThrow(
			"CANCELLED",
		);
		expect(backend.remove).toHaveBeenCalledWith("incoming-late.part");
	});

	it("finds the import code inside the IPC error", async () => {
		shellWith(async () => {
			throw new Error("Error invoking remote method 'originals:import': Error: STORAGE_FULL");
		});
		await expect(copyFile(file, backend as never)).rejects.toThrow(/^STORAGE_FULL$/);
		shellWith(async () => {
			throw new Error("something else");
		});
		await expect(copyFile(file, backend as never)).rejects.toThrow(/^FILE_READ_FAILED$/);
	});

	it("asks the main process for the free space", async () => {
		bridge.current = { originals: { freeBytes: async () => 1234 } };
		expect(await freeBytes()).toBe(1234);
	});
});
