import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { type Rendered, render } from "../../../test/render";
import type { PdfPages } from "../use-pdf-pages";

let view = "pages";
const currentPageMap = vi.fn();
vi.mock("../../reader-view", () => ({ useReaderView: () => view }));
vi.mock("../index", () => ({ currentPageMap: (book: unknown) => currentPageMap(book) }));

const { usePdfPages } = await import("../use-pdf-pages");

let seen: PdfPages | null | undefined;
const Probe = ({ book }: { book: ReturnType<typeof makeBook> }) => {
	seen = usePdfPages(book);
	return null;
};

let rendered: Rendered | undefined;
afterEach(() => {
	rendered?.unmount();
	view = "pages";
	currentPageMap.mockReset();
});

const pdf = makeBook({ fileFormat: "pdf", positionUnit: "word", wordCount: 500 });
const map = { starts: [0, 200, 400], status: ["lead", "lead", "aligned"] };

async function probe(book: ReturnType<typeof makeBook>) {
	rendered = await render(<Probe book={book} />);
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("usePdfPages (LESE-300)", () => {
	it("gives a text PDF read as Pages its real pages once the map is read", async () => {
		currentPageMap.mockResolvedValue(map);
		await probe(pdf);
		expect(seen?.pageCount).toBe(3);
		expect(seen?.pageOf(250)).toBe(1);
	});

	it("is undefined while the map is being read, so a summary waits for it", async () => {
		currentPageMap.mockReturnValue(new Promise(() => {}));
		await probe(pdf);
		expect(seen).toBeUndefined();
	});

	it("is null without a map, in the text view, for a page book and for another format", async () => {
		currentPageMap.mockResolvedValue(null);
		await probe(pdf);
		expect(seen).toBeNull();
		rendered?.unmount();

		currentPageMap.mockResolvedValue(map);
		view = "text";
		await probe(pdf);
		expect(seen).toBeNull();
		rendered?.unmount();

		view = "pages";
		currentPageMap.mockClear();
		await probe(makeBook({ fileFormat: "pdf", positionUnit: "page", wordCount: 3000 }));
		expect(seen).toBeNull();
		rendered?.unmount();

		await probe(makeBook({ fileFormat: "epub", positionUnit: "word", wordCount: 500 }));
		expect(seen).toBeNull();
		expect(currentPageMap).not.toHaveBeenCalled();
	});
});
