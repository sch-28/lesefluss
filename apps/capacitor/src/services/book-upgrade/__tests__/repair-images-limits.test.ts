import { BLOB_IMAGE_LIMITS } from "@lesefluss/book-import/utils/image-analysis";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadOriginalImages = vi.fn(async (): Promise<unknown[] | null> => []);
const reportEvent = vi.fn();
const storeBookImages = vi.fn(async () => 0);

vi.mock("@lesefluss/book-import/parsers/original-images", () => ({ loadOriginalImages }));
vi.mock("../../book-import/sources/read-file", () => ({
	readOriginalFile: async () => new ArrayBuffer(1),
}));
vi.mock("../../book-import/store-images", () => ({
	isStoringImages: () => false,
	storeBookImages,
}));
const storeBookBlobs = vi.fn(async (_id: string, blobs: unknown[]) => blobs.length);
vi.mock("../../blobs", () => ({
	isStoringBlobs: () => false,
	blobBackend: () => ({}),
	hashImages: async (images: { key: string }[]) => ({
		blobs: images.map(({ key }) => ({ sha256: key.repeat(64) })),
	}),
	storeBookBlobs,
}));
const parse = vi.fn(async (..._args: unknown[]) => ({
	payload: { images: [{ key: "a" }, { key: "b" }, { key: "c" }] },
}));
vi.mock("../../book-import/pipeline", () => ({ parse }));
vi.mock("../triggers", () => ({ idle: async () => {} }));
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
			{ id: "legacy", filePath: "/f.epub", fileFormat: "epub", source: null },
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
		const book = { id: "format", filePath: "/f.epub", fileFormat: "epub", source: null };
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
			const book = {
				id: `own-${fileFormat}`,
				filePath: `/f.${fileFormat}`,
				fileFormat,
				source: null,
			};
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
		const book = { id: "html", filePath: "/f.html", fileFormat: "html", source: null };
		await repairMissingImages(book, anchors, [], true);
		expect(storeBookImages).not.toHaveBeenCalled();
		expect(reportEvent).not.toHaveBeenCalled();
	});

	it("stores only the pictures an interrupted import left out, found by their hash (LESE-432.10)", async () => {
		const book = { id: "cut", filePath: "originals/x.epub", fileFormat: "epub", source: null };
		const shas = ["a", "b", "c"].map((c) => c.repeat(64));
		const cut = shas.map((key, word) => ({ word, key, alt: "" }));
		await repairMissingImages(book, cut, [shas[1]], true);
		expect(parse).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "bytes", fileName: "originals/x.epub" }),
			{ source: null },
		);
		expect(storeBookBlobs).toHaveBeenCalledWith(
			"cut",
			[{ sha256: shas[0] }, { sha256: shas[2] }],
			expect.anything(),
		);
		expect(loadOriginalImages, "none of them is named in the file").not.toHaveBeenCalled();

		await repairMissingImages(book, cut, [shas[1]], true);
		expect(parse, "once per session").toHaveBeenCalledTimes(1);
	});
});
