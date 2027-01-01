import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Chapter, GlossaryEntry } from "../../../services/db/schema";
import { click, flush, type Rendered, render } from "../../../test/render";

const { default: AnnotationsSheet } = await import("../annotations-sheet");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const chapters = [
	{ title: "One", startWord: 0, level: 0 },
	{ title: "Two", startWord: 100, level: 0 },
] as unknown as Chapter[];

async function open(
	onClose: () => void,
	onToggle: () => void,
	glossary: { entries: GlossaryEntry[]; onAdd: () => void } = { entries: [], onAdd: () => {} },
	hasWords = true,
	extra: {
		chapters?: Chapter[];
		goToPercent?: { wordCount: number; onGoTo: (word: number) => void };
		keepsContentsTab?: boolean;
		drawings?: ComponentProps<typeof AnnotationsSheet>["drawings"];
	} = {},
) {
	view = await render(
		<AnnotationsSheet
			isOpen
			opensOn="contents"
			onClose={onClose}
			chapters={chapters}
			currentChapterIndex={0}
			onJumpChapter={() => {}}
			bookmarks={[]}
			currentBookmarkId={null}
			onJumpBookmark={() => {}}
			onRenameBookmark={() => {}}
			onDeleteBookmark={() => {}}
			highlights={[]}
			onJumpHighlight={() => {}}
			glossary={glossary.entries}
			currentBookId="b1"
			onOpenEntry={() => {}}
			onAddEntry={glossary.onAdd}
			browse={{ isBrowsing: false, onToggle }}
			hasWords={hasWords}
			{...extra}
		/>,
	);
	await flush();
}

/** The drawer portals out of the render container. */
const buttonNamed = (name: string) =>
	[...document.body.querySelectorAll("button")].find(
		(b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name,
	);

describe("AnnotationsSheet", () => {
	it("a book with words lists its pages' drawings in a tab of their own (LESE-439.4 ac-3)", async () => {
		const close = vi.fn();
		await open(close, vi.fn(), undefined, true, {
			drawings: {
				drawnPageCount: 1,
				list: (onDone) => (
					<button type="button" onClick={onDone}>
						Page 3
					</button>
				),
			},
		});
		const tab = [...document.body.querySelectorAll<HTMLElement>("button")].find((b) =>
			b.textContent?.startsWith("Drawings"),
		);
		await click(tab as HTMLElement);
		await click(buttonNamed("Page 3") as HTMLElement);
		expect(close).toHaveBeenCalledTimes(1);
	});

	it("stays on Drawings when the last one is deleted, and a new opening has no such tab (LESE-442)", async () => {
		const sheet = (isOpen: boolean, drawnPageCount: number) => (
			<AnnotationsSheet
				isOpen={isOpen}
				onClose={() => {}}
				chapters={chapters}
				currentChapterIndex={0}
				onJumpChapter={() => {}}
				bookmarks={[]}
				currentBookmarkId={null}
				onJumpBookmark={() => {}}
				onRenameBookmark={() => {}}
				onDeleteBookmark={() => {}}
				highlights={[]}
				onJumpHighlight={() => {}}
				glossary={[]}
				currentBookId="b1"
				onOpenEntry={() => {}}
				onAddEntry={() => {}}
				drawings={{ drawnPageCount, list: () => <p>{drawnPageCount} listed</p> }}
			/>
		);
		const drawingsTab = () =>
			[...document.body.querySelectorAll<HTMLElement>('[aria-label="Annotations"] button')].find(
				(b) => b.textContent?.startsWith("Drawings"),
			);
		view = await render(sheet(true, 1));
		await click(drawingsTab() as HTMLElement);
		await view.rerender(sheet(true, 0));
		expect(document.body.textContent).toContain("0 listed");
		expect(drawingsTab()?.textContent, "no count of nothing").toBe("Drawings");
		await view.rerender(sheet(true, 1));
		expect(document.body.textContent, "Undo").toContain("1 listed");

		await view.rerender(sheet(true, 0));
		await view.rerender(sheet(false, 0));
		await view.rerender(sheet(true, 0));
		expect(drawingsTab()).toBeUndefined();
	});

	it("LESE-350: a book with only bookmarks (a comic without contents) has no tab control and is titled Bookmarks", async () => {
		await open(vi.fn(), vi.fn(), undefined, false, { chapters: [] });
		const dialog = document.body.querySelector('[role="dialog"]');
		const titleId = dialog?.getAttribute("aria-labelledby");
		expect(titleId ? document.getElementById(titleId)?.textContent : null).toBe("Bookmarks");
		expect(dialog?.querySelector('[aria-label="Annotations"]')).toBeNull();
		expect(dialog?.textContent).toContain("No bookmarks");
	});

	it("a PDF without an outline keeps an empty Contents tab and the menu's title (LESE-372)", async () => {
		await open(vi.fn(), vi.fn(), undefined, false, { chapters: [], keepsContentsTab: true });
		const dialog = document.body.querySelector('[role="dialog"]');
		const titleId = dialog?.getAttribute("aria-labelledby");
		expect(titleId ? document.getElementById(titleId)?.textContent : null).toBe(
			"Contents and annotations",
		);
		expect(dialog?.querySelector('[aria-label="Annotations"]')).not.toBeNull();
	});

	it("LESE-350: a comic with contents keeps its tabs", async () => {
		await open(vi.fn(), vi.fn(), undefined, false);
		const dialog = document.body.querySelector('[role="dialog"]');
		expect(dialog?.querySelector('[aria-label="Annotations"]')).not.toBeNull();
	});

	it("has a visible title, a Close control and a labelled Browse toggle", async () => {
		const onClose = vi.fn();
		const onToggle = vi.fn();
		await open(onClose, onToggle);
		const dialog = document.body.querySelector('[role="dialog"]');
		const titleId = dialog?.getAttribute("aria-labelledby");
		const title = titleId ? document.getElementById(titleId) : null;
		expect(title?.textContent).toBe("Contents and annotations");
		expect(title?.className).not.toContain("sr-only");

		const browse = buttonNamed("Browse");
		expect(browse?.getAttribute("aria-pressed")).toBe("false");
		browse?.click();
		expect(onToggle).toHaveBeenCalledOnce();

		buttonNamed("Close")?.click();
		expect(onClose).toHaveBeenCalled();
	});

	it("an empty glossary offers Add in the list, where the half-open sheet shows it (LESE-242)", async () => {
		const onAdd = vi.fn();
		await open(vi.fn(), vi.fn(), { entries: [], onAdd });
		const tab = [...document.body.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("Glossary"),
		);
		if (!tab) throw new Error("no Glossary tab");
		await click(tab);
		const adds = [...document.body.querySelectorAll("button")].filter(
			(b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === "Add glossary entry",
		);
		expect(adds, "one Add control, not the corner one too").toHaveLength(1);
		expect(adds[0].className, "in the flow, not pinned to the sheet's bottom").not.toContain(
			"fixed",
		);
		await click(adds[0]);
		expect(onAdd).toHaveBeenCalledOnce();
	});

	it("a glossary with entries keeps its corner Add button", async () => {
		const entry = { id: "g1", bookId: "b1", label: "Sefi" } as unknown as GlossaryEntry;
		await open(vi.fn(), vi.fn(), { entries: [entry], onAdd: vi.fn() });
		const tab = [...document.body.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("Glossary"),
		);
		if (!tab) throw new Error("no Glossary tab");
		await click(tab);
		expect(document.body.textContent).not.toContain("No entries yet");
		expect(buttonNamed("Add glossary entry")?.className).toContain("absolute");
	});

	it("a page book lists Contents and Bookmarks, without Highlights or Glossary", async () => {
		await open(vi.fn(), vi.fn(), undefined, false);
		const tabs = [...document.body.querySelectorAll('[aria-label="Annotations"] button')].map(
			(b) => b.getAttribute("aria-label") ?? b.textContent?.trim(),
		);
		expect(tabs).toEqual(["Contents", "Bookmarks"]);
	});

	it("has no percent field unless the reader gives one", async () => {
		await open(vi.fn(), vi.fn());
		expect(document.querySelector('input[aria-label="Go to percent"]')).toBeNull();
	});

	it("LESE-306: a book without contents still opens on Contents, for Go to percent", async () => {
		const onGoTo = vi.fn();
		await open(vi.fn(), vi.fn(), undefined, true, {
			chapters: [],
			goToPercent: { wordCount: 1000, onGoTo },
		});
		const tabs = [...document.body.querySelectorAll('[aria-label="Annotations"] button')].map(
			(b) => b.getAttribute("aria-label") ?? b.textContent?.trim(),
		);
		expect(tabs[0]).toBe("Contents");
		expect(document.querySelector('input[aria-label="Go to percent"]')).not.toBeNull();
		expect(document.body.textContent).toContain("This book has no table of contents.");
	});

	it("a book without contents and no percent field has no Contents tab", async () => {
		await open(vi.fn(), vi.fn(), undefined, true, { chapters: [] });
		const tabs = [...document.body.querySelectorAll('[aria-label="Annotations"] button')].map(
			(b) => b.getAttribute("aria-label") ?? b.textContent?.trim(),
		);
		expect(tabs).not.toContain("Contents");
	});
});
