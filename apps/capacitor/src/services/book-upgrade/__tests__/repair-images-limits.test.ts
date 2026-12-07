import { BLOB_IMAGE_LIMITS } from "@lesefluss/book-import/utils/image-analysis";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadEpubImages = vi.fn(async () => []);

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("@lesefluss/book-import/parsers/epub", () => ({ loadEpubImages }));
vi.mock("../../book-import/sources/read-file", () => ({
	readOriginalFile: async () => new ArrayBuffer(1),
}));
vi.mock("../../book-import/store-images", () => ({
	isStoringImages: () => false,
	storeBookImages: async () => 0,
}));
vi.mock("../../blobs", () => ({ isStoringBlobs: () => false }));
vi.mock("../../book-import/image-prepare", () => ({ prepareImageOffThread: vi.fn() }));

const { repairMissingImages } = await import("../repair-images");
const anchors = [{ word: 0, key: "/i/plate.jpg", alt: "" }];

describe("repairMissingImages limits", () => {
	beforeEach(() => loadEpubImages.mockClear());

	it("repairs a legacy book without limits, as before the image store", async () => {
		await repairMissingImages({ id: "legacy", filePath: "/f.epub" }, anchors, []);
		expect(loadEpubImages).toHaveBeenCalledWith(
			expect.anything(),
			["/i/plate.jpg"],
			expect.anything(),
			undefined,
		);
	});

	it("repairs a book-format book under the blob limits", async () => {
		await repairMissingImages({ id: "format", filePath: "/f.epub" }, anchors, [], true);
		expect(loadEpubImages).toHaveBeenCalledWith(
			expect.anything(),
			["/i/plate.jpg"],
			expect.anything(),
			BLOB_IMAGE_LIMITS,
		);
	});
});
