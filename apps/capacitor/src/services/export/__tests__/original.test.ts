import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";

const state = vi.hoisted(() => ({
	isWeb: true,
	stat: vi.fn(),
	copy: vi.fn(),
	deleteFile: vi.fn(),
	getUri: vi.fn(),
	share: vi.fn(),
	webFile: vi.fn(),
	download: vi.fn(),
}));

vi.mock("../../../utils/platform", () => ({
	get IS_WEB() {
		return state.isWeb;
	},
}));
vi.mock("@capacitor/filesystem", () => ({
	Directory: { Data: "DATA", Cache: "CACHE" },
	Filesystem: {
		stat: state.stat,
		copy: state.copy,
		deleteFile: state.deleteFile,
		getUri: state.getUri,
	},
}));
vi.mock("@capacitor/share", () => ({ Share: { share: state.share } }));
vi.mock("../../originals/web", () => ({ webOriginalFile: state.webFile }));
vi.mock("../index", () => ({ downloadBlob: state.download }));

const { exportOriginal } = await import("../original");

const SHA = "a".repeat(64);
const comic = makeBook({
	title: "Saga: Vol/1",
	fileFormat: "cbz",
	positionUnit: "page",
	filePath: `originals/${SHA}.cbz`,
});

beforeEach(() => {
	vi.clearAllMocks();
	state.isWeb = true;
	state.deleteFile.mockResolvedValue(undefined);
	state.getUri.mockResolvedValue({ uri: "file:///cache/Saga Vol 1.cbz" });
});

describe("exportOriginal (LESE-262.8 ac-4)", () => {
	it("web: downloads the stored file under the book's title", async () => {
		state.webFile.mockResolvedValue(new Blob(["PK"]));
		await expect(exportOriginal(comic)).resolves.toBe("exported");
		expect(state.webFile).toHaveBeenCalledWith(`${SHA}.cbz`);
		expect(state.download).toHaveBeenCalledWith(
			expect.any(Blob),
			"Saga  Vol 1.cbz",
			"application/vnd.comicbook+zip",
		);
	});

	it("web: says missing when the file is not on this device, or the book has none", async () => {
		state.webFile.mockRejectedValue(new DOMException("gone", "NotFoundError"));
		await expect(exportOriginal(comic)).resolves.toBe("missing");
		await expect(exportOriginal({ ...comic, filePath: null })).resolves.toBe("missing");
		expect(state.download).not.toHaveBeenCalled();
	});

	it("Android: copies the file natively under the title and shares the copy", async () => {
		state.isWeb = false;
		state.stat.mockResolvedValue({ size: 2 });
		state.share.mockResolvedValue({});
		await expect(exportOriginal(comic)).resolves.toBe("exported");
		expect(state.copy).toHaveBeenCalledWith({
			from: `originals/${SHA}.cbz`,
			directory: "DATA",
			to: "Saga  Vol 1.cbz",
			toDirectory: "CACHE",
		});
		expect(state.share).toHaveBeenCalledWith({
			files: ["file:///cache/Saga Vol 1.cbz"],
			dialogTitle: "Export file",
		});
	});

	it("Android: says missing without copying when the file is gone; a cancelled share is no error", async () => {
		state.isWeb = false;
		state.stat.mockRejectedValue(new Error("File does not exist"));
		await expect(exportOriginal(comic)).resolves.toBe("missing");
		expect(state.copy).not.toHaveBeenCalled();
		state.stat.mockResolvedValue({ size: 2 });
		state.share.mockRejectedValue(new Error("Share canceled"));
		await expect(exportOriginal(comic)).resolves.toBe("dismissed");
	});
});
