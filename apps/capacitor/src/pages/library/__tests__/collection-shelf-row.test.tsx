import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionWithCount } from "../../../services/db/queries/collections";
import { click, type Rendered, render } from "../../../test/render";
import type { SeriesEntry } from "../series-nav";

const navigate = vi.fn();
let location: { pathname: string; search: Record<string, string> } = {
	pathname: "/tabs/library",
	search: {},
};
let collections: CollectionWithCount[] = [];
let serials: { id: string; title: string; author: null; coverImage: null }[] = [];
let chapterCounts = new Map<string, number>();
const menuFor = vi.fn();

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	useLocation: () => location,
}));
vi.mock(
	"@lesefluss/ui/drawer",
	async () => (await import("../../../test/overlay-mocks")).drawerModule,
);
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useCollections: () => ({ data: collections }),
		useSeriesMemberships: () => ({ data: new Map() }),
		useBooks: () => ({ data: { books: [], covers: new Map() } }),
		useSeriesList: () => ({ data: serials }),
		useSeriesChapterCounts: () => ({ data: chapterCounts }),
		useSeriesActivity: () => ({ data: new Map() }),
	},
}));
vi.mock("../../../components/action-sheet", () => ({
	ActionSheet: ({
		open,
		items,
	}: {
		open: boolean;
		items: { label: string; onSelect: () => void }[];
	}): React.ReactNode =>
		open ? (
			<div data-testid="new-sheet">
				{items.map((i) => (
					<button key={i.label} type="button" onClick={i.onSelect}>
						{i.label}
					</button>
				))}
			</div>
		) : null,
}));
vi.mock("../../../services/social/collection-shares", () => ({
	useSharedCopyOwners: () => new Map([["shared", "from Anna"]]),
}));
vi.mock("../use-smart-shelves", () => ({
	useSmartShelves: () => ({ shelves: [], counts: new Map(), setBuiltInPinned: vi.fn() }),
}));
vi.mock("../../../components/smart-shelves/shelf-actions", () => ({
	openShelf: vi.fn(),
	ShelfActions: () => null,
}));
vi.mock("../../../components/collections/collection-actions", () => ({
	CollectionActions: ({
		collection,
		collections: siblings,
	}: {
		collection: CollectionWithCount | null;
		collections: CollectionWithCount[];
	}): React.ReactNode => {
		if (collection)
			menuFor(
				collection.id,
				siblings.map((c) => c.id),
			);
		return null;
	},
}));

const {
	default: CollectionShelfRow,
	inShelfOrder,
	splitChips,
} = await import("../collection-shelf-row");

function collection(id: string, seriesKey: string | null = null): CollectionWithCount {
	return {
		id,
		name: `C ${id}`,
		sortOrder: 1,
		ordered: seriesKey !== null,
		seriesKey,
		view: null,
		display: null,
		description: null,
		coverBookId: null,
		coverImage: null,
		sourceConnectorId: null,
		sourcePath: null,
		watched: false,
		deleted: false,
		createdAt: 1,
		updatedAt: 1,
		bookCount: 2,
	};
}

let rendered: Rendered | undefined;
beforeEach(() => {
	vi.clearAllMocks();
	location = { pathname: "/tabs/library", search: {} };
	collections = [];
	serials = [];
	chapterCounts = new Map();
});
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
});

const row = () =>
	[...(rendered?.container.querySelectorAll("[role=toolbar] button") ?? [])] as HTMLElement[];
const sheet = () => rendered?.container.querySelector("[data-testid=sheet]");

describe("splitChips", () => {
	it("keeps the first ones in the row and pulls an open overflow chip in", () => {
		const chips = "abcd".split("").map((id) => ({ id, active: id === "d" }));
		const { inline, more } = splitChips(chips, () => 1, 2);
		expect(inline.map((c) => c.id)).toEqual(["a", "b", "d"]);
		expect(more.map((c) => c.id)).toEqual(["c"]);
	});

	it("sends an empty chip to the sheet unless it is the open one", () => {
		const chips = [
			{ id: "unrated", n: 0, active: false },
			{ id: "reading", n: 3, active: false },
			{ id: "empty-open", n: 0, active: true },
		];
		const { inline, more } = splitChips(chips, (c) => c.n);
		expect(inline.map((c) => c.id)).toEqual(["reading", "empty-open"]);
		expect(more.map((c) => c.id)).toEqual(["unrated"]);
	});
});

describe("inShelfOrder", () => {
	it("lists book series in their collection order, so a reorder shows, and serials after", () => {
		const entry = (kind: "book" | "serial", id: string) => ({ kind, id }) as SeriesEntry;
		const ordered = inShelfOrder(
			[entry("serial", "s"), entry("book", "b"), entry("book", "a")],
			[{ id: "a" }, { id: "b" }],
		);
		expect(ordered.map((e) => e.id)).toEqual(["a", "b", "s"]);
	});
});

describe("CollectionShelfRow", () => {
	it("shows collections and series in one row, series with their count", async () => {
		collections = [collection("plain"), collection("dune", "dune")];
		serials = [{ id: "wn", title: "Worm", author: null, coverImage: null }];
		chapterCounts = new Map([["wn", 40]]);
		rendered = await render(<CollectionShelfRow activeId={undefined} activeShelfId={undefined} />);
		expect(row().map((b) => b.textContent)).toEqual([
			"New",
			"All",
			"C plain2",
			"C dune2",
			"Worm40",
			"",
		]);
		expect(rendered.container.querySelectorAll("[data-testid=shelf-series]")).toHaveLength(2);
		expect(rendered.container.textContent).not.toContain("#");

		await click(row()[3] as HTMLElement);
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/library", search: { collection: "dune" } });
		await click(row()[4] as HTMLElement);
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/library/series/$id", params: { id: "wn" } });
	});

	it("tells a friend's shared list apart by who it is from", async () => {
		collections = [collection("plain"), collection("shared")];
		rendered = await render(<CollectionShelfRow activeId={undefined} activeShelfId={undefined} />);
		expect(row().map((b) => b.textContent)).toEqual([
			"New",
			"All",
			"C plain2",
			"C shared from Anna2",
			"",
		]);
	});

	it("a series chip's right-click opens the collection menu among the series", async () => {
		collections = [collection("plain"), collection("dune", "dune"), collection("earth", "earth")];
		rendered = await render(<CollectionShelfRow activeId={undefined} activeShelfId={undefined} />);
		const dune = rendered.container.querySelector("[data-testid=shelf-series]") as HTMLElement;
		await act(async () => {
			dune.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
		});
		expect(menuFor).toHaveBeenLastCalledWith("dune", ["dune", "earth"]);
	});

	it("shows no 0 chip in the row and hides the row's scrollbar", async () => {
		collections = [{ ...collection("empty"), bookCount: 0 }, collection("full")];
		rendered = await render(<CollectionShelfRow activeId={undefined} activeShelfId={undefined} />);
		expect(row().map((b) => b.textContent)).toEqual(["New", "All", "C full2", ""]);
		const toolbar = rendered.container.querySelector("[role=toolbar]");
		expect(toolbar?.className).toContain("[&::-webkit-scrollbar]:hidden");
		await click(rendered.getButton("More"));
		expect(sheet()?.textContent).toContain("C empty");
	});

	it("puts chips past the limit in the More sheet and opens them from there", async () => {
		collections = Array.from({ length: 12 }, (_, i) => collection(`c${i}`));
		rendered = await render(<CollectionShelfRow activeId={undefined} activeShelfId={undefined} />);
		expect(rendered.container.querySelectorAll("[data-testid=shelf-collection]")).toHaveLength(10);
		await click(rendered.getButton("More, 2 more"));
		expect(sheet()?.textContent).toContain("C c11");
		const c11 = [...(sheet()?.querySelectorAll("button") ?? [])].find((b) =>
			b.textContent?.includes("C c11"),
		) as HTMLElement;
		await click(c11);
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/library", search: { collection: "c11" } });
		expect(sheet()).toBeNull();
	});

	it("opens All series from the More sheet once there is a series", async () => {
		collections = [collection("plain"), collection("dune", "dune")];
		rendered = await render(<CollectionShelfRow activeId={undefined} activeShelfId={undefined} />);
		await click(rendered.getButton("More"));
		const all = [...(sheet()?.querySelectorAll("button") ?? [])].find((b) =>
			b.textContent?.startsWith("All series"),
		) as HTMLElement;
		expect(all.textContent).toBe("All series1");
		await click(all);
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/library/all-series" });
		expect(sheet()).toBeNull();
	});

	it("leaves All series out of the More sheet without a series", async () => {
		collections = [collection("plain")];
		rendered = await render(<CollectionShelfRow activeId={undefined} activeShelfId={undefined} />);
		await click(rendered.getButton("More"));
		expect(sheet()?.textContent).not.toContain("All series");
	});

	it("starts the row with + New, offering a new collection, series and smart shelf", async () => {
		collections = [collection("a")];
		rendered = await render(<CollectionShelfRow activeId={undefined} activeShelfId={undefined} />);
		const toolbar = rendered.container.querySelector("[role=toolbar]");
		expect(toolbar?.firstElementChild?.textContent).toBe("New");
		await click(rendered.getButton("New"));
		await click(rendered.getButton("New series"));
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/library/collections/new",
			search: { series: true },
		});
		await click(rendered.getButton("New"));
		await click(rendered.getButton("New collection"));
		expect(navigate).toHaveBeenLastCalledWith({ to: "/tabs/library/collections/new" });
		await click(rendered.getButton("New"));
		await click(rendered.getButton("New smart shelf"));
		expect(navigate).toHaveBeenLastCalledWith({ to: "/tabs/library/shelves/new" });
	});
});
