import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "@/test/book-fixture";
import { click, flush, render } from "@/test/render";

const link = vi.hoisted(() => ({ addFileToPageBook: vi.fn() }));
vi.mock("@/services/book-import/page-book-link", () => link);
vi.mock("@/services/book-import/sources/file-picker", () => ({
	pickFileFromPicker: async () => ({ name: "atlas.pdf", size: 10 }),
}));
vi.mock("@/services/originals", () => ({ canKeepOriginals: () => true }));

const { PagePlaceholder } = await import("../page-placeholder");

const book = makeBook({ id: "atlas", positionUnit: "page", wordCount: 3_000 });
const show = () =>
	render(<PagePlaceholder book={book} position={1_000} pageCount={3} fileMissing />);

afterEach(() => {
	document.body.innerHTML = "";
	link.addFileToPageBook.mockReset();
});

describe("a page book whose file is not on this device", () => {
	it("says so, shows the kept page and offers to add the file", async () => {
		const view = await show();
		expect(view.text()).toContain("This file isn't on this device");
		expect(view.text()).toContain("Your place, page 2 of 3, is kept.");
		expect(view.queryButton("Add the file")).not.toBeNull();
	});

	it("says a different file is not this book and offers another pick", async () => {
		link.addFileToPageBook.mockResolvedValue("different");
		const view = await show();
		await click(view.getButton("Add the file"));
		await flush();
		expect(view.container.querySelector("[role=alert]")?.textContent).toBe(
			"This is a different file, not this book. Nothing was changed.",
		);
		expect(view.queryButton("Choose another file")).not.toBeNull();
		expect(view.text()).toContain("page 2 of 3");
	});

	it("says a deleted book took no file", async () => {
		link.addFileToPageBook.mockResolvedValue("gone");
		const view = await show();
		await click(view.getButton("Add the file"));
		await flush();
		expect(view.container.querySelector("[role=alert]")?.textContent).toContain(
			"no longer in your library",
		);
	});

	it("shows the file being added while it copies", async () => {
		link.addFileToPageBook.mockReturnValue(new Promise(() => {}));
		const view = await show();
		await click(view.getButton("Add the file"));
		expect(view.container.querySelector("[role=status]")?.textContent).toContain("Adding the file");
		expect(view.queryButton("Add the file")).toBeNull();
	});
});
