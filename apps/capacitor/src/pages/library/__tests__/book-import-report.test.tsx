import { emptyImportReport, serializeImportReport } from "@lesefluss/book-import/import-report";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { type Rendered, render } from "../../../test/render";
import { BookImportReport, PAGE_BOOK_NOTE } from "../book-import-report";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const mount = async (json: string | null) => {
	view = await render(<BookImportReport json={json} />);
	return view;
};

describe("BookImportReport", () => {
	it("tells a page book it has no text, and never that no text was lost", async () => {
		view = await render(
			<BookImportReport json={serializeImportReport(emptyImportReport())} isPageBook />,
		);
		const toggle = view.getButton(/Import report/);
		await act(async () => toggle.click());
		expect(view.text()).toContain(PAGE_BOOK_NOTE);
		expect(view.text()).not.toContain("No text was lost");
	});

	it("renders nothing for a book without a report", async () => {
		const v = await mount(null);
		expect(v.container.innerHTML).toBe("");
	});

	it("shows a collapsed row with the number of notes, opening to the list", async () => {
		const report = {
			...emptyImportReport(),
			unknownElements: { "svg-caption": 2 },
			imagesScaled: 1,
			linksDropped: 3,
		};
		const v = await mount(serializeImportReport(report));
		const toggle = v.getButton(/Import report/);
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(toggle.textContent).toContain("3 notes");
		const panel = v.container.querySelector(
			`#${CSS.escape(toggle.getAttribute("aria-controls") ?? "")}`,
		);
		expect(panel?.hasAttribute("hidden")).toBe(true);

		await act(async () => toggle.click());
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(panel?.hasAttribute("hidden")).toBe(false);
		expect(v.text()).toContain("2 unknown elements kept as plain text (<svg-caption>)");
		expect(v.text()).toContain("1 image larger than the limit, scaled down");
		expect(v.text()).toContain("3 links");
		expect(v.text()).toContain("No text was lost.");
	});

	it("says what text is missing when a part of the file was skipped", async () => {
		const v = await mount(serializeImportReport({ ...emptyImportReport(), sectionsSkipped: 1 }));
		await act(async () => v.getButton(/Import report/).click());
		expect(v.text()).toContain("1 part of the file couldn't be read, and its text is missing");
		expect(v.text()).not.toContain("No text was lost.");
	});

	it("shows a clean report without a badge", async () => {
		const v = await mount(serializeImportReport(emptyImportReport()));
		expect(v.getButton(/Import report/).textContent).not.toMatch(/note/);
		await act(async () => v.getButton(/Import report/).click());
		expect(v.text()).toContain("Everything in the file was carried over.");
	});
});
