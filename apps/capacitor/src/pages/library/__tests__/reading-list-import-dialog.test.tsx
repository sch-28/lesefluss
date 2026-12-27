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
const overlay = vi.hoisted(() => ({ isDesktop: false }));
vi.mock("../../../hooks/use-media-query", () => ({ useDesktopOverlay: () => overlay.isDesktop }));
const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
const pickReadingListFile = vi.fn();
vi.mock("../../../services/book-import/sources/file-picker", () => ({
	pickReadingListFile: () => pickReadingListFile(),
}));

const { ReadingListImportDialog, TYPING_SETTLE_MS } = await import("../reading-list-import-dialog");

const onCreate = vi.fn();
const onClose = vi.fn();
let view: Rendered;
beforeEach(async () => {
	vi.clearAllMocks();
	session.isLoggedIn = true;
	overlay.isDesktop = false;
	view = await render(
		<ReadingListImportDialog open isCreating={false} onClose={onClose} onCreate={onCreate} />,
	);
});
afterEach(() => {
	view.unmount();
	vi.useRealTimers();
});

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
		expect(skipped?.textContent).toContain("1 line isn't an issue and is skipped");
		expect(skipped?.textContent).not.toContain("Line 5");
		await click(view.getButton("Show"));
		expect(skipped?.textContent).not.toContain("My Hickman order");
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

	it("names a pasted list after its title line, unlike any collection", async () => {
		view.unmount();
		view = await render(
			<ReadingListImportDialog
				open
				isCreating={false}
				takenNames={["Hickman's Marvel", "hickman's marvel 2"]}
				onClose={() => {}}
				onCreate={onCreate}
			/>,
		);
		type("textarea", "Hickman's Marvel\nAvengers Vol. 5 #1");
		await flush();
		const name = () =>
			(view.container.querySelector("input[aria-label='Collection name']") as HTMLInputElement)
				.value;
		expect(name()).toBe("Hickman's Marvel 3");

		type("textarea", "Avengers Vol. 5 #1\nNew Avengers Vol. 3 #1");
		await flush();
		expect(name()).toBe("Avengers Vol. 5 reading order");
	});

	it("keeps the name typed on New collection over the list's own", async () => {
		view.unmount();
		view = await render(
			<ReadingListImportDialog
				open
				isCreating={false}
				initialName="Saga of the week"
				onClose={() => {}}
				onCreate={onCreate}
			/>,
		);
		type("textarea", "Hickman's Marvel\nAvengers Vol. 5 #1");
		await flush();
		await click(source("Link"));
		await click(source("Paste"));
		type("textarea", "Hickman's Marvel\nAvengers Vol. 5 #1");
		await flush();
		await click(create());
		expect(onCreate.mock.calls[0][0].name).toBe("Saga of the week");
	});

	it("scrolls on a phone as one page: no inner scroller, long lists fold", async () => {
		const lines = Array.from({ length: 30 }, (_, i) => `Avengers Vol. 5 #${i + 1}`);
		type("textarea", ["My order", ...lines].join("\n"));
		await flush();
		const scrollers = [...view.container.querySelectorAll(":not(textarea)")].filter((el) =>
			/overflow-(y-)?(auto|scroll)|max-h-/.test(el.getAttribute("class") ?? ""),
		);
		expect(scrollers.map((el) => el.tagName)).toEqual([]);
		expect(view.container.querySelectorAll("ol li")).toHaveLength(5);
		expect(view.container.querySelector("textarea")?.getAttribute("rows")).toBe("3");
		await click(view.getButton("Show all 30"));
		expect(view.container.querySelectorAll("ol li")).toHaveLength(30);
	});

	it("keeps one body height on desktop so Create never moves", async () => {
		view.unmount();
		overlay.isDesktop = true;
		view = await render(
			<ReadingListImportDialog open isCreating={false} onClose={() => {}} onCreate={onCreate} />,
		);
		const form = view.container.querySelector("form") as HTMLFormElement;
		const body = form.firstElementChild as HTMLElement;
		const formClass = form.className;
		expect(formClass).toMatch(/\bh-\[/);
		expect(body.className).toMatch(/flex-1/);
		expect(body.className).toMatch(/overflow-y-auto/);
		expect(body.contains(create())).toBe(false);

		type("textarea", "Avengers Vol. 5 #1\nAvengers Vol. 5 #2");
		await flush();
		expect(form.className).toBe(formClass);
		await click(source("Link"));
		expect(form.className).toBe(formClass);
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

	it("says when no line is an issue, once typing pauses (LESE-421.2)", async () => {
		vi.useFakeTimers();
		const count = () => view.container.querySelector("[data-testid=reading-list-count]");
		const isHidden = () => count()?.classList.contains("invisible");
		type("textarea", "Avengers Vol");
		await act(async () => {});
		expect(isHidden(), "a half-typed first issue flickers no 'No issues found'").toBe(true);
		type("textarea", "Avengers Vol. 5 #1");
		await act(async () => {});
		expect(count()?.textContent).toBe("1 entry, in this order");

		type("textarea", "My Hickman order");
		await act(async () => {});
		expect(isHidden()).toBe(true);
		const rows = view.container.querySelector("textarea")?.getAttribute("rows");
		act(() => {
			vi.advanceTimersByTime(TYPING_SETTLE_MS);
		});
		expect(count()?.textContent).toBe("No issues found");
		expect(isHidden()).toBe(false);
		type("textarea", "My Hickman order\nAvengers Vol");
		await act(async () => {});
		expect(isHidden(), "resuming typing hides the line but keeps the layout").toBe(true);
		expect(view.container.querySelector("textarea")?.getAttribute("rows")).toBe(rows);
		expect(create().disabled).toBe(true);
	});

	it("keeps a renamed list's name when the source changes (LESE-421.2)", async () => {
		type("textarea", "Hickman's Marvel\nAvengers Vol. 5 #1");
		await flush();
		type("input[aria-label='Collection name']", "My order");
		await click(source("Link"));
		await click(source("Paste"));
		type("textarea", "Avengers Vol. 5 #1\nAvengers Vol. 5 #2");
		await flush();
		const name = view.container.querySelector<HTMLInputElement>(
			"input[aria-label='Collection name']",
		);
		expect(name?.value).toBe("My order");
	});

	it("says why Create is off while the name is empty (LESE-421.2)", async () => {
		type("textarea", "Avengers Vol. 5 #1");
		await flush();
		expect(view.text()).not.toContain("Give the collection a name");
		type("input[aria-label='Collection name']", "  ");
		expect(create().disabled).toBe(true);
		expect(view.text()).toContain("Give the collection a name to create it.");
		const name = view.container.querySelector("input[aria-label='Collection name']");
		expect(name?.getAttribute("aria-invalid")).toBe("true");
	});

	it("asks a signed-out reader to sign in or paste instead of loading a link", async () => {
		view.unmount();
		session.isLoggedIn = false;
		view = await render(
			<ReadingListImportDialog open isCreating={false} onClose={onClose} onCreate={onCreate} />,
		);
		await click(source("Link"));
		expect(view.text()).toContain("Sign in to load a reading order from a link");
		expect(view.container.querySelector("input[aria-label='Reading order link']")).toBeNull();
		await click(view.getButton("Sign in"));
		expect(onClose).toHaveBeenCalled();
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/settings/sync" });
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

	it("keeps a loaded .cbl list when the next picker is dismissed (LESE-421.2)", async () => {
		pickReadingListFile.mockResolvedValueOnce({ name: "x.cbl", bytes: new Uint8Array([1]) });
		readReadingListFile.mockReturnValueOnce({
			name: "Marvel part 7",
			entries: [{ title: "Avengers (5) #35", series: "Avengers", number: 35, volume: "5" }],
		});
		await click(source(".cbl file"));
		await click(view.getButton("Choose .cbl file"));
		pickReadingListFile.mockRejectedValueOnce(new Error("CANCELLED"));
		await click(view.getButton("Choose .cbl file"));
		expect(view.text()).toContain("1 entry, in this order");
		expect(create().disabled).toBe(false);
	});
});
