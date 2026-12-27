import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../../test/render";

vi.mock("../../../components/entry-dialog", () => ({
	EntryDialog: (p: { open: boolean; children?: React.ReactNode }) =>
		p.open ? <div>{p.children}</div> : null,
}));
const session = vi.hoisted(() => ({ isLoggedIn: true }));
vi.mock("../../../contexts/sync-context", () => ({ useSyncContext: () => session }));
const fetchReadingOrderUrl = vi.fn();
const readReadingListFile = vi.fn();
vi.mock("../../../services/reading-list-import", () => ({
	fetchReadingOrderUrl: (url: string) => fetchReadingOrderUrl(url),
	readReadingListFile: (bytes: Uint8Array, name: string) => readReadingListFile(bytes, name),
}));
const pickReadingListFile = vi.fn();
vi.mock("../../../services/book-import/sources/file-picker", () => ({
	pickReadingListFile: () => pickReadingListFile(),
}));

const { ReadingListImportDialog } = await import("../reading-list-import-dialog");

const onCreate = vi.fn();
let view: Rendered;
beforeEach(async () => {
	vi.clearAllMocks();
	session.isLoggedIn = true;
	view = await render(
		<ReadingListImportDialog open isCreating={false} onClose={() => {}} onCreate={onCreate} />,
	);
});
afterEach(() => view.unmount());

function type(selector: string, value: string) {
	const field = view.container.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement;
	const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
	act(() => {
		Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

const create = () => view.getButton(/^Create collection/);
const source = (name: string) =>
	[...view.container.querySelectorAll("[data-slot=segmented-control] button")].find(
		(b) => b.textContent === name,
	) as HTMLButtonElement;

describe("ReadingListImportDialog", () => {
	it("previews pasted lines, lists the ones it skips and creates only on confirm", async () => {
		expect(create().disabled).toBe(true);
		type("textarea", "My Hickman order\nAvengers Vol. 5 #1-2\n\nInfinity (Event)\nsee the notes");
		await flush();

		expect(view.container.querySelector("[data-testid=reading-list-count]")?.textContent).toBe(
			"3 entries, in this order",
		);
		expect(view.text()).toContain("Avengers Vol. 5 #2");
		const skipped = view.container.querySelector("[data-testid=reading-list-unparsed]");
		expect(skipped?.textContent).toContain("2 lines aren't issues and are skipped");
		expect(skipped?.textContent).toContain("Line 1: My Hickman order");
		expect(skipped?.textContent).toContain("Line 5: see the notes");
		expect(onCreate).not.toHaveBeenCalled();

		type("input[aria-label='Collection name']", "Hickman");
		await click(create());
		expect(onCreate).toHaveBeenCalledTimes(1);
		const [list] = onCreate.mock.calls[0];
		expect(list.name).toBe("Hickman");
		expect(list.entries.map((entry: { title: string }) => entry.title)).toEqual([
			"Avengers Vol. 5 #1",
			"Avengers Vol. 5 #2",
			"Infinity (Event)",
		]);
	});

	it("loads a link through the server and shows the same preview", async () => {
		fetchReadingOrderUrl.mockResolvedValueOnce({
			name: "Jonathan Hickman's Marvel",
			entries: [
				{ title: "Secret Warriors #1", series: "Secret Warriors", number: 1, volume: null },
			],
			unparsed: [],
		});
		await click(source("Link"));
		type("input[aria-label='Reading order link']", "https://comicbookreadingorders.com/guides/x/");
		await click(view.getButton("Load"));
		expect(fetchReadingOrderUrl).toHaveBeenCalledWith(
			"https://comicbookreadingorders.com/guides/x/",
		);
		expect(view.text()).toContain("1 entry, in this order");
		await click(create());
		expect(onCreate).toHaveBeenCalledWith({
			name: "Jonathan Hickman's Marvel",
			entries: [
				{ title: "Secret Warriors #1", series: "Secret Warriors", number: 1, volume: null },
			],
		});
	});

	it("says why a link was refused", async () => {
		fetchReadingOrderUrl.mockRejectedValueOnce(new Error("READING_ORDER_HOST_NOT_ALLOWED"));
		await click(source("Link"));
		type("input[aria-label='Reading order link']", "https://example.com/list");
		await click(view.getButton("Load"));
		expect(view.container.querySelector("[role=alert]")?.textContent).toContain(
			"comicbookreadingorders.com only",
		);
		expect(create().disabled).toBe(true);

		type("input[aria-label='Reading order link']", "https://comicbookreadingorders.com/x/");
		expect(view.container.querySelector("[role=alert]")).toBeNull();
	});

	it("says when no line is an issue", async () => {
		type("textarea", "My Hickman order");
		await flush();
		expect(view.container.querySelector("[data-testid=reading-list-count]")?.textContent).toBe(
			"No issues found",
		);
		expect(create().disabled).toBe(true);
	});

	it("asks a signed-out reader to sign in or paste instead of loading a link", async () => {
		view.unmount();
		session.isLoggedIn = false;
		view = await render(
			<ReadingListImportDialog open isCreating={false} onClose={() => {}} onCreate={onCreate} />,
		);
		await click(source("Link"));
		expect(view.text()).toContain("Sign in to load a reading order from a link");
		expect(view.container.querySelector("input[aria-label='Reading order link']")).toBeNull();
	});

	it("keeps .cbl files working through the same preview", async () => {
		pickReadingListFile.mockResolvedValueOnce({ name: "x.cbl", bytes: new Uint8Array([1]) });
		readReadingListFile.mockReturnValueOnce({
			name: "Marvel part 7",
			entries: [{ title: "Avengers (5) #35", series: "Avengers", number: 35, volume: "5" }],
		});
		await click(source(".cbl file"));
		await click(view.getButton("Choose .cbl file"));
		expect(readReadingListFile).toHaveBeenCalledWith(new Uint8Array([1]), "x.cbl");
		await click(create());
		expect(onCreate).toHaveBeenCalledWith({
			name: "Marvel part 7",
			entries: [{ title: "Avengers (5) #35", series: "Avengers", number: 35, volume: "5" }],
		});
	});

	it("says why a .cbl file was refused and creates nothing", async () => {
		pickReadingListFile.mockResolvedValueOnce({ name: "x.cbl", bytes: new Uint8Array([1]) });
		readReadingListFile.mockImplementationOnce(() => {
			throw new Error("READING_LIST_TOO_LARGE");
		});
		await click(source(".cbl file"));
		await click(view.getButton("Choose .cbl file"));
		expect(view.container.querySelector("[role=alert]")?.textContent).toContain(
			"too large to import",
		);
		expect(create().disabled).toBe(true);
	});

	it("shows nothing for a dismissed picker", async () => {
		pickReadingListFile.mockRejectedValueOnce(new Error("CANCELLED"));
		await click(source(".cbl file"));
		await click(view.getButton("Choose .cbl file"));
		expect(view.container.querySelector("[role=alert]")).toBeNull();
	});
});
