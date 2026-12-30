import { beforeEach, describe, expect, it, vi } from "vitest";

const getBook = vi.fn();
const recordOriginal = vi.fn();
const releaseOriginal = vi.fn(async () => {});

vi.mock("../../db/queries/books", () => ({ getBook }));
vi.mock("../commit", () => ({ recordOriginal }));
vi.mock("../../originals", () => ({
	keepOriginal: vi.fn(),
	platformBackend: vi.fn(),
	releaseOriginal,
}));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: vi.fn() } }));

const { landTextOriginal } = await import("../text-original");

const backend = {} as never;
const kept = () => ({
	name: "abc.epub",
	filePath: "originals/abc.epub",
	sha256: "abc",
	done: vi.fn(),
});

describe("landTextOriginal (LESE-397.6)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		recordOriginal.mockResolvedValue(true);
	});

	it("keeps the file as the book's original when its fingerprint matches", async () => {
		getBook.mockResolvedValue({ deleted: false, filePath: null, sourceSha256: "abc" });
		const file = kept();
		expect(await landTextOriginal("b1", file, "epub", backend)).toBe("attached");
		expect(recordOriginal).toHaveBeenCalledWith(
			"b1",
			{ filePath: "originals/abc.epub", sha256: "abc", format: "epub" },
			undefined,
		);
		expect(releaseOriginal).not.toHaveBeenCalled();
		expect(file.done).toHaveBeenCalled();
	});

	it("makes the book a PDF once its PDF is here, so its pages are offered (LESE-432.7 ac-2)", async () => {
		getBook.mockResolvedValue({ deleted: false, filePath: null, sourceSha256: "abc" });
		await landTextOriginal("b1", kept(), "pdf", backend);
		expect(recordOriginal).toHaveBeenCalledWith("b1", expect.anything(), "pdf");
	});

	it("releases a different file and never records it", async () => {
		getBook.mockResolvedValue({ deleted: false, filePath: null, sourceSha256: "other" });
		expect(await landTextOriginal("b1", kept(), "epub", backend)).toBe("different");
		expect(recordOriginal).not.toHaveBeenCalled();
		expect(releaseOriginal).toHaveBeenCalledWith("originals/abc.epub", null, backend);
	});

	it("leaves a book that already has its file unchanged", async () => {
		getBook.mockResolvedValue({
			deleted: false,
			filePath: "originals/old.epub",
			sourceSha256: "abc",
		});
		expect(await landTextOriginal("b1", kept(), "epub", backend)).toBe("attached");
		expect(recordOriginal).not.toHaveBeenCalled();
		expect(releaseOriginal).toHaveBeenCalled();
	});

	it("releases the file for a deleted or missing book", async () => {
		for (const book of [{ deleted: true, filePath: null, sourceSha256: "abc" }, undefined]) {
			getBook.mockResolvedValue(book);
			expect(await landTextOriginal("b1", kept(), "epub", backend)).toBe("gone");
		}
		expect(recordOriginal).not.toHaveBeenCalled();
	});
});
