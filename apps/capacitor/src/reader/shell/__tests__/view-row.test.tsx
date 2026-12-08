import { afterEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../../test/render";

const file = vi.hoisted(() => ({ isOnDevice: true, keptPath: null as string | null }));
vi.mock("@/services/db/queries", () => ({
	queries: { getBook: async () => ({ filePath: file.keptPath }) },
}));
vi.mock("@/services/originals", () => ({
	openOriginal: async () => {
		if (!file.isOnDevice) throw new Error("FILE_READ_FAILED");
		return { size: 10, read: async () => new Uint8Array() };
	},
}));

const { useViewRow } = await import("../view-row");
const { readerViewOf, setReaderView } = await import("@/services/reader-view");
type Book = import("@/services/db/schema").Book;

const book = (over: Partial<Book> = {}) =>
	({
		id: "b1",
		fileFormat: "pdf",
		filePath: "originals/b1.pdf",
		wordCount: 500,
		...over,
	}) as Book;

function Row({ of }: { of: Book }) {
	return <div data-testid="host">{useViewRow(of)}</div>;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	file.isOnDevice = true;
	file.keptPath = null;
	localStorage.clear();
});

async function mount(of: Book) {
	view = await render(<Row of={of} />);
	for (let i = 0; i < 5; i++) await flush();
	return view;
}

const item = (r: Rendered, name: string) =>
	[...r.container.querySelectorAll<HTMLButtonElement>("[data-slot=segmented-control] button")].find(
		(b) => b.textContent === name,
	);

describe("the Aa popover's Show row", () => {
	it("switches a PDF with text between Text and Original PDF, remembered per book", async () => {
		const r = await mount(book());
		expect(r.container.querySelector('[aria-label="Read as"]')).not.toBeNull();
		expect(item(r, "Text")?.getAttribute("aria-checked")).toBe("true");
		expect(r.text()).toContain("Your font and layout, with RSVP and read aloud");
		await click(item(r, "Original PDF") as HTMLElement);
		expect(readerViewOf("b1")).toBe("pages");
		expect(readerViewOf("another")).toBe("text");
		expect(item(r, "Original PDF")?.getAttribute("aria-checked")).toBe("true");
		expect(r.text()).toContain("The PDF's own pages, exactly as printed");
		const hintId = r.container
			.querySelector('[aria-label="Read as"]')
			?.getAttribute("aria-describedby");
		expect(r.container.querySelector(`[id="${hintId}"]`)?.textContent).toContain("own pages");
	});

	it("says pages need the file when it is not on this device, and offers only Text", async () => {
		file.isOnDevice = false;
		setReaderView("b1", "pages");
		const r = await mount(book());
		expect(r.text()).toContain("the original PDF is not on this device");
		expect(item(r, "Text")?.getAttribute("aria-checked")).toBe("true");
		expect(item(r, "Original PDF")?.disabled).toBe(true);
		expect(readerViewOf("b1")).toBe("pages");
	});

	it("shows on a PDF whose file landed after the reader got its row", async () => {
		file.keptPath = "originals/b1.pdf";
		const r = await mount(book({ filePath: null }));
		expect(r.container.querySelector("[data-appearance-row=view]")).not.toBeNull();
		expect(item(r, "Original PDF")?.disabled).toBe(false);
	});

	it.each([
		["an EPUB", { fileFormat: "epub" }],
		["a PDF without text", { wordCount: 0 }],
		["a PDF whose file was never kept", { filePath: null }],
	])("%s has no Show row", async (_, over) => {
		const r = await mount(book(over as Partial<Book>));
		expect(r.container.querySelector("[data-appearance-row=view]")).toBeNull();
	});
});
