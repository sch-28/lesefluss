import { TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ size: 0, read: vi.fn(async () => new ArrayBuffer(4)) }));
vi.mock("../../originals", () => ({
	openOriginal: async () => ({ size: io.size, read: async () => new Uint8Array() }),
}));
vi.mock("../../book-import/sources/read-file", () => ({ readOriginalFile: io.read }));
vi.mock("../../sync/index", () => ({ withSyncLock: <T>(fn: () => Promise<T>) => fn() }));

const { readOriginalForBackup } = await import("../index");

describe("an original read for a backup", () => {
	it("is read whole up to the text import limit", async () => {
		io.size = TEXT_IMPORT_MAX_BYTES;
		await expect(readOriginalForBackup("originals/a.pdf")).resolves.toBeInstanceOf(ArrayBuffer);
	});

	it("is left out above it, never read whole", async () => {
		io.size = TEXT_IMPORT_MAX_BYTES + 1;
		io.read.mockClear();
		await expect(readOriginalForBackup("originals/b.pdf")).rejects.toThrow("ORIGINAL_TOO_LARGE");
		expect(io.read).not.toHaveBeenCalled();
	});
});
