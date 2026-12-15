import { BLOB_IMAGE_LIMITS } from "@lesefluss/book-import/utils/image-analysis";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadOriginalImages = vi.fn(async (): Promise<unknown[] | null> => []);
const reportEvent = vi.fn();
const storeBookImages = vi.fn(async () => 0);

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("@lesefluss/book-import/parsers/original-images", () => ({ loadOriginalImages }));
vi.mock("../../book-import/sources/read-file", () => ({
	readOriginalFile: async () => new ArrayBuffer(1),
}));
vi.mock("../../book-import/store-images", () => ({
	isStoringImages: () => false,
	storeBookImages,
}));
vi.mock("../../blobs", () => ({ isStoringBlobs: () => false }));
vi.mock("../../book-import/image-prepare", () => ({ prepareImageOffThread: vi.fn() }));
vi.mock("../../telemetry", () => ({ reportEvent, errorMessage: String }));

const { repairMissingImages } = await import("../repair-images");
const anchors = [{ word: 0, key: "/i/plate.jpg", alt: "" }];

describe("repairMissingImages", () => {
	beforeEach(() => {
		loadOriginalImages.mockClear();
		reportEvent.mockClear();
		storeBookImages.mockClear();
	});

	it("repairs a legacy book without limits, as before the image store", async () => {
		await repairMissingImages(
			{ id: "legacy", filePath: "/f.epub", fileFormat: "epub" },
			anchors,
			[],
		);
		expect(loadOriginalImages).toHaveBeenCalledWith(
			"epub",
			expect.anything(),
			["/i/plate.jpg"],
			expect.anything(),
			undefined,
		);
	});

	it("repairs a book-format book under the blob limits", async () => {
		const book = { id: "format", filePath: "/f.epub", fileFormat: "epub" };
		await repairMissingImages(book, anchors, [], true);
		expect(loadOriginalImages).toHaveBeenCalledWith(
			"epub",
			expect.anything(),
			["/i/plate.jpg"],
			expect.anything(),
			BLOB_IMAGE_LIMITS,
		);
	});

	it("reads an FB2, DOCX or MOBI original in its own format", async () => {
		for (const fileFormat of ["fb2", "docx", "mobi"]) {
			const book = { id: `own-${fileFormat}`, filePath: `/f.${fileFormat}`, fileFormat };
			await repairMissingImages(book, [{ word: 0, key: "pic.png", alt: "" }], [], true);
			expect(loadOriginalImages).toHaveBeenLastCalledWith(
				fileFormat,
				expect.anything(),
				["pic.png"],
				expect.anything(),
				BLOB_IMAGE_LIMITS,
			);
		}
		expect(reportEvent).not.toHaveBeenCalled();
	});

	it("skips quietly a format it cannot read images back from", async () => {
		loadOriginalImages.mockResolvedValueOnce(null);
		const book = { id: "html", filePath: "/f.html", fileFormat: "html" };
		await repairMissingImages(book, anchors, [], true);
		expect(storeBookImages).not.toHaveBeenCalled();
		expect(reportEvent).not.toHaveBeenCalled();
	});
});
