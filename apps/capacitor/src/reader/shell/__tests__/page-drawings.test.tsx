import { DEFAULT_PAGE_OPTIONS } from "@lesefluss/core";
import { type ComponentProps, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/components/toast";
import type { PageMarkRow } from "../../../services/db/schema";
import { makeBook } from "../../../test/book-fixture";
import { click, flush, type Rendered, render } from "../../../test/render";
import type { MarkShape } from "../../pages/marks/mark-model";
import type { MarksIO } from "../../pages/marks/marks-io";
import type { MarksStore } from "../../pages/marks/marks-store";
import { PageDrawingContext } from "../../pages/marks/page-drawing";
import { PageMarksLayer } from "../../pages/marks/page-marks-layer";
import { useDrawingState } from "../../pages/marks/use-drawing-state";
import type { PageRenderer } from "../../pages/page-renderer";
import type { PageNav } from "../layout-views/pages";
import { PageContents } from "../page-contents";
import { DrawDock } from "../page-drawing-controls";

const exporting = vi.hoisted(() => ({
	getBook: vi.fn(async (id: string) => ({ id })),
	exportWithDrawingsToasted: vi.fn(async () => {}),
}));
vi.mock("@/services/db/queries/books", async (actual) => ({
	...(await actual<object>()),
	getBook: exporting.getBook,
}));
vi.mock("@/services/export/drawings", () => ({
	exportWithDrawingsToasted: exporting.exportWithDrawingsToasted,
}));

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const NO_IO: MarksIO = {
	load: async () => [],
	add: async () => {},
	update: async () => {},
	setDeleted: async () => {},
};

type Seed = { page: number; shape: MarkShape };
const stroke: MarkShape = {
	kind: "pen",
	color: "blue",
	width: "medium",
	geom: { pts: [100, 100, 900, 900] },
	text: null,
};
const note = (text: string): MarkShape => ({
	kind: "text",
	color: "pink",
	width: "thin",
	geom: { x: 1000, y: 2000, w: 3500 },
	text,
});

const ioWith = (seeds: Seed[]): MarksIO => ({
	...NO_IO,
	load: async (bookId) =>
		seeds.map(
			({ page, shape }, i): PageMarkRow => ({
				...shape,
				id: `m${i}`,
				bookId,
				page,
				geom: JSON.stringify(shape.geom),
				deleted: false,
				createdAt: i + 1,
				updatedAt: i + 1,
			}),
		),
});

const keepOption =
	(keep: (hidden: boolean) => void) =>
	({ marksHidden }: { marksHidden?: boolean }) =>
		keep(!!marksHidden);

/** The drawer portals out of the render container. */
const all = (selector: string) => [...document.body.querySelectorAll<HTMLElement>(selector)];
const buttonNamed = (name: string) =>
	all("button").find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name);

/** A page book's notes list and its first page's marks, with the hidden option kept as the book keeps it. */
function Reader({
	seeds,
	onJumpPage = () => {},
	pages = null,
	onKeep = () => {},
	onStore = () => {},
	isOpen = true,
	io: givenIO,
}: {
	seeds: Seed[];
	isOpen?: boolean;
	io?: MarksIO;
	onJumpPage?: (page: number) => void;
	pages?: PageRenderer | null;
	onKeep?: (hidden: boolean) => void;
	onStore?: (store: MarksStore) => void;
}) {
	const [isHidden, setHidden] = useState(false);
	const [io] = useState(() => givenIO ?? ioWith(seeds));
	const keep = (hidden: boolean) => {
		onKeep(hidden);
		setHidden(hidden);
	};
	const options = {
		options: { ...DEFAULT_PAGE_OPTIONS, marksHidden: isHidden },
		change: keepOption(keep),
	};
	const drawing = useDrawingState("b", options, undefined, io);
	onStore(drawing.marks);
	return (
		<PageDrawingContext.Provider value={drawing}>
			<PageMarksLayer index={0} size={{ width: 400, height: 600 }} />
			<PageContents
				book={makeBook({ id: "b", fileFormat: "cbz" })}
				chapters={[]}
				bookmarks={null}
				isOpen={isOpen}
				onClose={() => {}}
				position={0}
				pageOf={() => 0}
				view={{ jumpTo: onJumpPage, api: { goToWord: () => {} } } as unknown as PageNav}
				pages={pages}
			/>
		</PageDrawingContext.Provider>
	);
}

/** Opens the notes list once the marks are read, as a reader opens it. */
async function openReader(props: ComponentProps<typeof Reader>) {
	view = await render(<Reader {...props} isOpen={false} />);
	await flush();
	await view.rerender(<Reader {...props} isOpen />);
	await flush();
}

describe("the notes list's drawings", () => {
	it("opens on the pages with marks, in page order, each with its count and its text notes in full", async () => {
		const onJumpPage = vi.fn();
		const long = `Who is this? ${"word ".repeat(80)}<b>not bold</b>`;
		await openReader({
			onJumpPage,
			seeds: [
				{ page: 11, shape: note(long) },
				{ page: 11, shape: stroke },
				{ page: 2, shape: stroke },
				{ page: 11, shape: note("Second note") },
			],
		});
		const rows = all('[data-testid="drawings-page"]');
		expect(rows.map((row) => row.querySelector("span")?.textContent)).toEqual([
			"Page 31 drawing",
			"Page 121 drawing, 2 notes",
		]);
		expect(rows[1].textContent).toContain(long);
		expect(rows[1].textContent).toContain("Second note");
		expect(rows[1].querySelector("b")).toBeNull();

		await click(rows[1]);
		expect(onJumpPage, "with how far down the page its drawing starts").toHaveBeenCalledWith(
			11,
			0.01,
		);
	});

	it("a black note's bar takes the text colour, so it shows on a dark theme (LESE-439)", async () => {
		await openReader({
			seeds: [
				{ page: 0, shape: { ...note("In black"), color: "black" } },
				{ page: 1, shape: note("In pink") },
			],
		});
		const bars = all('[data-testid="drawings-page"] [style]').map((bar) => bar.style.borderColor);
		expect(bars).toHaveLength(2);
		expect(bars[0]).toBe("var(--foreground)");
		expect(bars[1]).not.toBe(bars[0]);
	});

	it("LESE-432.5 ac-5: a row's jump counts from the top of a page shown with cropped margins", async () => {
		const onJumpPage = vi.fn();
		let crop: { x: number; y: number; width: number; height: number } | null = null;
		const pages = {
			measure: async () => {
				crop = { x: 0, y: 0.1, width: 1, height: 0.5 };
				return { width: 1, height: 1 };
			},
			cropOf: () => crop,
		} as unknown as PageRenderer;
		await openReader({ onJumpPage, pages, seeds: [{ page: 4, shape: note("Low") }] });
		await click(all('[data-testid="drawings-page"]')[0]);
		await flush();
		expect(onJumpPage).toHaveBeenCalledTimes(1);
		expect(onJumpPage.mock.calls[0][0]).toBe(4);
		expect(onJumpPage.mock.calls[0][1]).toBeCloseTo(0.2);
	});

	it("hides every mark and shows them again unchanged, kept with the book", async () => {
		const onKeep = vi.fn();
		let store: MarksStore | undefined;
		await openReader({
			onKeep,
			onStore: (kept) => {
				store = kept;
			},
			seeds: [
				{ page: 0, shape: stroke },
				{ page: 0, shape: note("Keep me") },
			],
		});
		const before = store?.marksOn(0);
		const shapes = () => view?.container.querySelectorAll("svg path").length ?? 0;
		const notes = () => view?.container.querySelectorAll('[data-testid="page-note"]').length ?? 0;
		expect([shapes(), notes()]).toEqual([1, 1]);

		await click(document.body.querySelector('[data-testid="drawings-hide"]') as HTMLElement);
		expect(onKeep).toHaveBeenLastCalledWith(true);
		expect([shapes(), notes()]).toEqual([0, 0]);
		expect(buttonNamed("Show drawings")).toBeDefined();
		expect(document.body.textContent, "hiding syncs, and says so").toContain(
			"Hidden on all your devices",
		);

		await click(document.body.querySelector('[data-testid="drawings-hide"]') as HTMLElement);
		expect(onKeep).toHaveBeenLastCalledWith(false);
		expect([shapes(), notes()]).toEqual([1, 1]);
		expect(store?.marksOn(0)).toEqual(before);
	});
});

describe("deleting a page's drawings from the list (LESE-439.4 ac-1)", () => {
	const seeds = [
		{ page: 2, shape: stroke },
		{ page: 2, shape: stroke },
		{ page: 2, shape: note("Mine") },
		{ page: 5, shape: note("Other") },
	];
	/** Keeps what it is told, as the database does. */
	function keepingIO(canDelete = true) {
		const kept = new Map<string, PageMarkRow>();
		const io: MarksIO = {
			load: async (bookId) => {
				if (kept.size === 0)
					for (const row of await ioWith(seeds).load(bookId)) kept.set(row.id, row);
				return [...kept.values()].filter((row) => !row.deleted);
			},
			add: async (rows) => {
				for (const row of rows) kept.set(row.id, row);
			},
			update: async (row) => void kept.set(row.id, row),
			setDeleted: async (ids, deleted) => {
				if (!canDelete) throw new Error("disk full");
				for (const id of ids) kept.set(id, { ...(kept.get(id) as PageMarkRow), deleted });
			},
		};
		const live = () => [...kept.values()].filter((row) => !row.deleted);
		return { io, kept, live };
	}
	const rowsShown = () =>
		all('[data-testid="drawings-page"]').map((row) => row.querySelector("span")?.textContent);
	afterEach(() => vi.restoreAllMocks());

	it("removes all of them at once, stores each deletion, and Undo brings the same ones back", async () => {
		const said = vi.spyOn(toast, "success").mockReturnValue("t");
		const { io, kept, live } = keepingIO();
		await openReader({ seeds: [], io });
		expect(rowsShown()).toEqual(["Page 32 drawings, 1 note", "Page 61 note"]);
		await click(buttonNamed("Delete 2 drawings, 1 note on page 3") as HTMLElement);
		await flush();
		expect(rowsShown()).toEqual(["Page 61 note"]);
		expect(["m0", "m1", "m2"].map((id) => kept.get(id)?.deleted)).toEqual([true, true, true]);
		expect(kept.get("m3")?.deleted).toBe(false);
		expect(said).toHaveBeenCalledTimes(1);
		const [message, options] = said.mock.calls[0] as unknown as [
			string,
			{ action: { label: string; onClick: () => void } },
		];
		expect([message, options.action.label]).toEqual([
			"2 drawings, 1 note deleted on page 3",
			"Undo",
		]);
		options.action.onClick();
		await flush();
		expect(rowsShown()).toEqual(["Page 32 drawings, 1 note", "Page 61 note"]);
		const back = live().filter((row) => row.page === 2);
		expect(back.map(({ kind, geom, text }) => ({ kind, geom, text }))).toEqual(
			["m0", "m1", "m2"].map((id) => {
				const { kind, geom, text } = kept.get(id) as PageMarkRow;
				return { kind, geom, text };
			}),
		);
		expect(kept.get("m0")?.deleted, "a synced deletion is final").toBe(true);
	});

	it("lists the page again and takes its toast back when the deletion was not stored", async () => {
		const said = vi.spyOn(toast, "success").mockReturnValue("t");
		const dismissed = vi.spyOn(toast, "dismiss").mockReturnValue("t");
		const failed = vi.spyOn(toast, "error").mockReturnValue("t");
		await openReader({ seeds: [], io: keepingIO(false).io });
		await click(buttonNamed("Delete 1 note on page 6") as HTMLElement);
		await flush();
		expect(rowsShown()).toContain("Page 61 note");
		expect(failed.mock.calls[0]?.[0]).toBe("Couldn't delete the page's drawings.");
		const options = said.mock.calls[0]?.[1] as { id: string };
		expect(dismissed).toHaveBeenCalledWith(options.id);
	});
});

describe("the drawing dock", () => {
	function Dock() {
		const options = { options: DEFAULT_PAGE_OPTIONS, change: () => {} };
		const drawing = useDrawingState("b", options, undefined, NO_IO);
		return (
			<DrawDock drawing={drawing} hasText turns={null} isRtl={false} pageLabel="Page 1 of 1" />
		);
	}

	it("holds toasts above it, so a failed save never covers Undo and Done (LESE-439.3)", async () => {
		view = await render(<Dock />);
		const dock = document.body.querySelector('[data-testid="draw-dock"]');
		expect(dock?.hasAttribute("data-toast-clear")).toBe(true);
	});

	it("LESE-432.5 ac-4: while colour and width are open the pages take no press, so closing them draws nothing", async () => {
		view = await render(<Dock />);
		await click(document.body.querySelector('[data-testid="draw-style"]') as HTMLElement);
		await flush();
		expect(document.body.querySelector('[data-testid="draw-color-blue"]')).not.toBeNull();
		expect(document.body.style.pointerEvents).toBe("none");
	});
});

describe("hidden marks kept with the book", () => {
	function Probe({ isHidden, keep }: { isHidden: boolean; keep: (hidden: boolean) => void }) {
		const options = {
			options: { ...DEFAULT_PAGE_OPTIONS, marksHidden: isHidden },
			change: keepOption(keep),
		};
		const drawing = useDrawingState("b", options, undefined, NO_IO);
		return (
			<button type="button" onClick={drawing.reveal} data-hidden={String(drawing.isHidden)}>
				reveal
			</button>
		);
	}

	it("follows a change from another device, and a new mark shows them again", async () => {
		const keep = vi.fn();
		view = await render(<Probe isHidden={false} keep={keep} />);
		const shown = () => view?.container.querySelector("button")?.dataset.hidden;
		expect(shown()).toBe("false");
		await view.rerender(<Probe isHidden keep={keep} />);
		await flush();
		expect(shown()).toBe("true");
		expect(keep).not.toHaveBeenCalled();
		await click(view.container.querySelector("button") as HTMLElement);
		expect(shown()).toBe("false");
		expect(keep).toHaveBeenCalledWith(false);
	});
});

describe("the notes list's export (LESE-297.5)", () => {
	it("exports the book with its drawings from the list", async () => {
		await openReader({ seeds: [{ page: 3, shape: stroke }] });
		const button = document.body.querySelector<HTMLElement>('[data-testid="drawings-export"]');
		expect(button?.getAttribute("aria-label")).toBe("Export with drawings");
		await click(button as HTMLElement);
		await flush();
		expect(exporting.getBook).toHaveBeenCalledWith("b");
		expect(exporting.exportWithDrawingsToasted).toHaveBeenCalledWith({ id: "b" });
	});

	it("offers no export without marks", async () => {
		await openReader({ seeds: [] });
		expect(document.body.querySelector('[data-testid="drawings-export"]')).toBeNull();
	});
});
