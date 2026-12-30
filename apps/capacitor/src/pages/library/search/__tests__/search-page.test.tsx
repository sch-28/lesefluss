import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GlossaryEntry } from "@/services/db/schema";
import type { SearchGroup, SearchResult } from "@/services/search/library-search";
import { markMatches } from "@/services/search/marked";
import { click, flush, type Rendered, render } from "@/test/render";

const search = vi.hoisted(() => ({
	pending: new Map<string, (groups: SearchGroup[]) => void>(),
	answer: null as ((query: string) => SearchGroup[]) | null,
}));
vi.mock("@/services/search/library-search", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/services/search/library-search")>()),
	searchLibrary: (query: string) =>
		search.answer
			? Promise.resolve(search.answer(query))
			: new Promise<SearchGroup[]>((resolve) => search.pending.set(query, resolve)),
}));
const text = vi.hoisted(() => ({
	answer: null as ((query: string) => SearchGroup | null) | null,
	fail: false,
	hold: null as Promise<void> | null,
	calls: 0,
	coverage: {
		available: true,
		enabled: true,
		building: false,
		counts: { books: { searchable: 2, total: 2 }, chapters: { searchable: 0, total: 0 } },
	},
}));
vi.mock("@/services/search/text-search", () => ({
	searchText: async (query: string) => {
		text.calls++;
		if (text.fail) throw new Error("fts5: syntax error");
		if (text.hold) await text.hold;
		return text.answer?.(query) ?? null;
	},
}));
vi.mock("@/services/search/text-index", () => ({
	textIndex: { coverage: async () => text.coverage, subscribe: () => () => {} },
}));
vi.mock("@/services/search/text-place", () => ({
	textPlaceKey: (bookId: string, char: number) => ["place", bookId, char],
	textPlace: async (_bookId: string, char: number) => ({
		word: char + 1000,
		chapter: "Chapter Two",
		share: 37,
	}),
}));
const wide = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/use-media-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/hooks/use-media-query")>()),
	useMediaQuery: () => wide.on,
}));
vi.mock("@/services/db/hooks", () => {
	const mutation = { mutate: () => {} };
	return {
		queryHooks: {
			useBooks: () => ({ data: { books: [], covers: new Map() } }),
			useAddGlossaryEntry: () => mutation,
			useUpdateGlossaryEntry: () => mutation,
			useDeleteGlossaryEntry: () => mutation,
		},
	};
});
vi.mock("@lesefluss/ui/drawer", () => {
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return {
		Drawer: ({ open, children }: { open: boolean; children?: React.ReactNode }) =>
			open ? <div data-testid="glossary-sheet">{children}</div> : null,
		DrawerContent: Pass,
		DrawerDescription: Pass,
		DrawerHeader: Pass,
		DrawerTitle: Pass,
	};
});

const { default: LibrarySearchPage } = await import("../search-page");
const { parseLibrarySearch } = await import("../search-params");

const result = (
	kind: SearchResult["kind"],
	id: string,
	text: string,
	query: string,
	extra: Partial<SearchResult> = {},
): SearchResult => ({
	kind,
	id,
	bookId: "b1",
	bookTitle: "Dune",
	title: markMatches(text, query),
	sub: null,
	detail: text,
	word: kind === "highlight" || kind === "bookmark" ? 42 : null,
	date: null,
	...extra,
});

const globalEntry = {
	id: "g1",
	bookId: null,
	label: "spice",
	notes: "the spice must flow",
	color: "",
	hideMarker: false,
} as GlossaryEntry;

function groupsFor(query: string): SearchGroup[] {
	const highlights = Array.from({ length: 7 }, (_, i) =>
		result("highlight", `h${i}`, `the ${query} ${i}`, query),
	);
	return [
		{ kind: "book", count: 1, items: [result("book", "b1", `${query} book`, query)] },
		{ kind: "highlight", count: highlights.length, items: highlights },
		{
			kind: "glossary",
			count: 2,
			items: [
				result("glossary", "g1", "spice", query, {
					bookId: null,
					bookTitle: null,
					glossaryEntry: globalEntry,
				}),
				result("glossary", "g2", "worm", query),
			],
		},
	];
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	search.pending.clear();
	search.answer = null;
	wide.on = false;
	text.answer = null;
	text.fail = false;
	text.calls = 0;
	text.coverage = {
		available: true,
		enabled: true,
		building: false,
		counts: { books: { searchable: 2, total: 2 }, chapters: { searchable: 0, total: 0 } },
	};
});

async function open(url: string) {
	const root = createRootRoute();
	const page = createRoute({
		getParentRoute: () => root,
		path: "/tabs/library/search",
		validateSearch: parseLibrarySearch,
		component: function Page() {
			const { q = "", kind = null } = page.useSearch();
			return <LibrarySearchPage q={q} kind={kind} />;
		},
	});
	const reader = createRoute({
		getParentRoute: () => root,
		path: "/tabs/reader/$id",
		component: () => <div data-testid="reader" />,
	});
	const router = createRouter({
		routeTree: root.addChildren([page, reader]),
		history: createMemoryHistory({ initialEntries: [url] }),
	});
	view = await render(<RouterProvider router={router} />);
	await flush();
	return router;
}

const input = () => view?.container.querySelector("input[type=search]") as HTMLInputElement;
const rows = () => [...(view?.container.querySelectorAll("[data-testid=search-result]") ?? [])];

async function type(value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input(), value);
		input().dispatchEvent(new Event("input", { bubbles: true }));
	});
}

async function settleDebounce() {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 260));
	});
	await flush();
}

describe("library search view (LESE-9.1)", () => {
	it("groups hits by kind with counts and marks, five rows each until Show all", async () => {
		search.answer = groupsFor;
		const router = await open("/tabs/library/search?q=dune");
		await flush();
		expect(input().value).toBe("dune");
		const chips = [...(view?.container.querySelectorAll("[data-slot=filter-chip]") ?? [])].map(
			(c) => c.textContent,
		);
		expect(chips).toEqual(["All10", "Books1", "Highlights and notes7", "Glossary2"]);
		expect(
			view?.container.querySelector("[data-testid=search-group-highlight] h2")?.textContent,
		).toBe("Highlights and notes");
		expect(
			view?.container.querySelectorAll(
				"[data-testid=search-group-highlight] [data-testid=search-result]",
			),
		).toHaveLength(5);
		expect(view?.container.querySelector("[data-kind=book] mark")?.textContent).toBe("dune");
		await click(view?.getButton("Show all 7") as HTMLButtonElement);
		expect(router.state.location.search).toEqual({ q: "dune", kind: "highlight" });
	});

	it("never lets an older query's late answer replace the newer one's", async () => {
		await open("/tabs/library/search");
		await type("du");
		await settleDebounce();
		await type("dune");
		await settleDebounce();
		expect(search.pending.has("du") && search.pending.has("dune")).toBe(true);
		await act(async () => search.pending.get("dune")?.(groupsFor("dune")));
		await flush();
		await act(async () => search.pending.get("du")?.(groupsFor("du")));
		await flush();
		expect(rows()[0]?.textContent).toContain("dune book");
		expect(view?.container.textContent).not.toContain("du book");
	});

	it("keeps the old rows while the next query runs, instead of collapsing the list", async () => {
		await open("/tabs/library/search");
		await type("dune");
		await settleDebounce();
		await act(async () => search.pending.get("dune")?.(groupsFor("dune")));
		await flush();
		await type("dunes");
		await settleDebounce();
		expect(rows()[0]?.textContent).toContain("dune book");
		expect(view?.container.querySelector("[aria-busy=true]")).not.toBeNull();
	});

	it("opens a highlight at its word, a book-bound glossary entry in its book, and a global entry's sheet", async () => {
		search.answer = groupsFor;
		const router = await open("/tabs/library/search?q=dune");
		await flush();
		await click(rows().find((r) => r.textContent?.includes("the dune 0")) as HTMLElement);
		expect(router.state.location.pathname).toBe("/tabs/reader/b1");
		expect(router.state.location.search).toEqual({ at: 42 });

		await act(async () => router.history.back());
		await flush();
		await flush();
		await click(rows().find((r) => r.textContent?.includes("worm")) as HTMLElement);
		expect(router.state.location.pathname).toBe("/tabs/reader/b1");
		expect(router.state.location.search).toEqual({});

		await act(async () => router.history.back());
		await flush();
		await flush();
		expect(input().value).toBe("dune");
		await click(rows().find((r) => r.textContent?.includes("spice")) as HTMLElement);
		expect(router.state.location.pathname).toBe("/tabs/library/search");
		const sheet = view?.container.querySelector("[data-testid=glossary-sheet]");
		expect(sheet?.textContent).toContain("spice");
		expect(sheet?.textContent).not.toContain("Jump to first mention");
	});

	it("on a wide screen a click previews the hit, and Open here opens it", async () => {
		wide.on = true;
		search.answer = groupsFor;
		const router = await open("/tabs/library/search?q=dune");
		await flush();
		await click(rows().find((r) => r.textContent?.includes("the dune 2")) as HTMLElement);
		expect(router.state.location.pathname).toBe("/tabs/library/search");
		const preview = view?.container.querySelector("[data-testid=search-preview]");
		expect(preview?.textContent).toContain("the dune 2");
		await click(view?.getButton("Open here") as HTMLButtonElement);
		expect(router.state.location.pathname).toBe("/tabs/reader/b1");
		expect(router.state.location.search).toEqual({ at: 42 });
	});

	it("Enter opens the first hit, on a wide screen the one the arrows moved to (LESE-432.11)", async () => {
		search.answer = groupsFor;
		const key = (name: string) =>
			act(async () => {
				input().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
			});
		const router = await open("/tabs/library/search?q=dune");
		await flush();
		await key("Enter");
		await flush();
		expect(router.state.location.pathname).toBe("/tabs/reader/b1");
		view?.unmount();

		wide.on = true;
		const wideRouter = await open("/tabs/library/search?q=dune");
		await flush();
		await key("ArrowUp");
		await key("ArrowDown");
		await key("ArrowDown");
		expect(view?.container.querySelector("[aria-current]")?.textContent).toContain("the dune 1");
		await key("Enter");
		await flush();
		expect(wideRouter.state.location.search).toEqual({ at: 42 });
	});

	it("shows a hint before typing and says when nothing matches", async () => {
		search.answer = () => [];
		await open("/tabs/library/search");
		expect(view?.text()).toContain("Search everywhere");
		await type("zzz");
		await settleDebounce();
		expect(view?.text()).toContain('Nothing in your library matches "zzz"');
	});

	it("never says Nothing found while the first query is still waiting for its debounce", async () => {
		await open("/tabs/library/search");
		await type("dune");
		expect(view?.text()).not.toContain("Nothing found");
		expect(view?.container.querySelector("[role=status]")).not.toBeNull();
		await settleDebounce();
		expect(view?.text()).not.toContain("Nothing found");
		await act(async () => search.pending.get("dune")?.(groupsFor("dune")));
		await flush();
		expect(rows()[0]?.textContent).toContain("dune book");
	});

	it("keeps Nothing found while the next query runs, instead of an empty chip bar", async () => {
		await open("/tabs/library/search");
		await type("zzz");
		await settleDebounce();
		await act(async () => search.pending.get("zzz")?.([]));
		await flush();
		expect(view?.text()).toContain("Nothing found");
		await type("zzzy");
		await settleDebounce();
		expect(view?.text()).toContain("Nothing found");
		expect(view?.container.querySelector("[data-slot=filter-chip]")).toBeNull();
	});
});

function textGroup(query: string): SearchGroup {
	const hit = (id: string, bookId: string, char: number, more?: number): SearchResult => ({
		...result("text", id, `…the ${query} passage ${id}`, query),
		bookId,
		bookTitle: bookId === "b1" ? "Dune" : "Emma",
		char,
		more,
		passage: markMatches(`long passage with ${query} inside ${id}`, query),
	});
	const items = [
		hit("t1", "b1", 10, 4),
		hit("t2", "b1", 20),
		hit("t3", "b1", 30),
		hit("t4", "b1", 40),
	];
	return {
		kind: "text",
		count: 6,
		items: [...items, hit("t5", "b1", 50), hit("t6", "b2", 5)],
		overview: [items[0], hit("t6", "b2", 5)],
	};
}

describe("text inside books in the search view (LESE-9.3)", () => {
	it("shows passages after books, one per book in All, with their place (LESE-413.9)", async () => {
		search.answer = groupsFor;
		text.answer = textGroup;
		await open("/tabs/library/search?q=spice");
		await flush();
		await flush();
		const groups = [
			...(view?.container.querySelectorAll("[data-testid^=search-group-]") ?? []),
		].map((g) => g.getAttribute("data-testid"));
		expect(groups.slice(0, 2)).toEqual(["search-group-book", "search-group-text"]);
		const passages = [
			...(view?.container.querySelectorAll(
				"[data-testid=search-group-text] [data-testid=search-result]",
			) ?? []),
		];
		expect(passages.map((r) => r.textContent?.match(/passage (t\d)/)?.[1])).toEqual(["t1", "t6"]);
		expect(passages[0]?.textContent).toContain("Chapter Two · 37% · +4 more passages");
		expect(passages[0]?.querySelector("mark")?.textContent).toBe("spice");
		expect(view?.getButton("Show all 6")).toBeTruthy();
	});

	it("opens a passage at the word holding its first match", async () => {
		search.answer = groupsFor;
		text.answer = textGroup;
		const router = await open("/tabs/library/search?q=spice");
		await flush();
		await click(rows().find((r) => r.textContent?.includes("passage t6")) as HTMLElement);
		await flush();
		expect(router.state.location.pathname).toBe("/tabs/reader/b2");
		expect(router.state.location.search).toEqual({ at: 1005, q: "spice" });
	});

	it("previews the whole passage on a wide screen", async () => {
		wide.on = true;
		search.answer = groupsFor;
		text.answer = textGroup;
		const router = await open("/tabs/library/search?q=spice");
		await flush();
		await click(rows().find((r) => r.textContent?.includes("passage t6")) as HTMLElement);
		await flush();
		const preview = view?.container.querySelector("[data-testid=search-preview]");
		expect(preview?.textContent).toContain("long passage with spice inside t6");
		expect(preview?.textContent).toContain("Chapter Two · 37%");
		// The app's one card surface, never a hand-built border box.
		expect(preview?.className).toContain("bg-card");
		await click(view?.getButton("Open here") as HTMLButtonElement);
		await flush();
		expect(router.state.location.search).toEqual({ at: 1005, q: "spice" });
	});

	it("on a wide screen previews the passage the All list shows first, not the best ranked (LESE-414)", async () => {
		wide.on = true;
		search.answer = () => [];
		text.answer = (query) => {
			const group = textGroup(query);
			return { ...group, overview: [group.items[2], group.items[5]] };
		};
		await open("/tabs/library/search?q=spice");
		await flush();
		await flush();
		const preview = view?.container.querySelector("[data-testid=search-preview]");
		expect(preview?.textContent).toContain("long passage with spice inside t3");
	});

	it("keeps the other kinds when book text fails, and Try again searches it again", async () => {
		search.answer = groupsFor;
		text.fail = true;
		await open("/tabs/library/search?q=spice");
		await flush();
		expect(rows()[0]?.textContent).toContain("spice book");
		expect(view?.text()).toContain("Search failed");
		text.fail = false;
		text.answer = textGroup;
		const before = text.calls;
		await click(view?.getButton("Try again") as HTMLButtonElement);
		await flush();
		expect(text.calls).toBe(before + 1);
		expect(view?.text()).not.toContain("Search failed");
		expect(view?.container.querySelector("[data-testid=search-group-text]")).not.toBeNull();
	});

	it("LESE-412.2: shows the other kinds while book text is still searched, then adds the passages", async () => {
		search.answer = groupsFor;
		text.answer = textGroup;
		let release = () => {};
		text.hold = new Promise((resolve) => {
			release = resolve;
		});
		try {
			await open("/tabs/library/search?q=spice");
			await flush();
			expect(rows()[0]?.textContent).toContain("spice book");
			expect(view?.container.querySelector("[data-testid=search-group-text]")).toBeNull();
			expect(view?.container.querySelector("[aria-busy=true]"), "still searching").not.toBeNull();
			release();
			await vi.waitFor(async () => {
				await flush();
				expect(view?.container.querySelector("[data-testid=search-group-text]")).not.toBeNull();
			});
			expect(view?.container.querySelector("[aria-busy=true]")).toBeNull();
		} finally {
			text.hold = null;
		}
	});

	it("says Search failed, not Nothing found, when only book text could have matched", async () => {
		search.answer = () => [];
		text.fail = true;
		await open("/tabs/library/search?q=spice");
		await flush();
		expect(view?.text()).toContain("Search failed");
		expect(view?.text()).not.toContain("Nothing found");
		expect(view?.getButton("Try again")).toBeTruthy();
	});

	it("tells when book text is not searched, or only part of it yet", async () => {
		search.answer = groupsFor;
		text.coverage = { ...text.coverage, enabled: false };
		await open("/tabs/library/search?q=spice");
		await flush();
		expect(view?.text()).toContain("Book text search is off.");
		expect(view?.container.querySelector("a[href='/tabs/settings/search']")).not.toBeNull();
		view?.unmount();

		text.coverage = {
			...text.coverage,
			enabled: true,
			counts: { books: { searchable: 1, total: 3 }, chapters: { searchable: 0, total: 0 } },
		};
		await open("/tabs/library/search?q=spice");
		await flush();
		expect(view?.text()).toContain("Text searched in 1 of 3 books so far.");
		view?.unmount();

		text.coverage = { ...text.coverage, available: false };
		search.answer = () => [];
		await open("/tabs/library/search?q=spice");
		await flush();
		expect(view?.text()).toContain("Searching inside book text is not available");
		expect(view?.text()).toContain("Nothing found");
	});
});
