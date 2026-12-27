import { normalizeSeriesKey } from "@lesefluss/core";
import {
	createBrowserHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act, useState, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { click, flush, type Rendered, render } from "../../../test/render";

const createWithBooks = vi.fn(async (_vars: unknown) => ({ id: "c-new" }));
const editCollection = vi.fn(async (_vars: unknown) => {});
const editMutate = vi.fn();
const toastSuccess = vi.fn();
const deleteCollection = vi.fn();
const restoreBooks = vi.fn();
const watchFolder = vi.fn(async () => "w1");
const unwatchFolder = vi.fn(async () => {});
vi.mock("../../../services/connectors/folder-watch", () => ({
	watchFolder: (...args: unknown[]) => watchFolder(...(args as [])),
	unwatchFolder: (...args: unknown[]) => unwatchFolder(...(args as [])),
}));
const importList = vi.fn(async (_list?: unknown) => ({
	collectionId: "rl1",
	name: "Marvel part 7",
	total: 2,
	inLibrary: 1,
}));
vi.mock("../reading-list-import-dialog", () => ({
	ReadingListImportDialog: (p: {
		open: boolean;
		initialName?: string;
		onCreate: (list: unknown) => void;
	}) =>
		p.open ? (
			<button
				type="button"
				data-initial-name={p.initialName}
				onClick={() => p.onCreate({ name: "Marvel part 7", entries: [] })}
			>
				Create from reading list
			</button>
		) : null,
}));
vi.mock("../library-refresh-label", () => ({
	useLibraryRefreshLabel: () => "Check folders",
	watchCheckWhen: (label: string) => `when you tap ${label}`,
}));
vi.mock("../collection-download-all", () => ({
	CollectionStreamAllRow: (p: { collection: { id: string }; books: { id: string }[] }) => (
		<p data-testid="stream-all-row">
			Stream all row for {p.collection.id}: {p.books.map((b) => b.id).join(",")}
		</p>
	),
}));
vi.mock("../../../components/toast", () => ({
	toast: { success: (...args: unknown[]) => toastSuccess(...args), error: vi.fn(), info: vi.fn() },
}));

vi.mock("virtua", () => ({
	Virtualizer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/book-cover", () => ({ default: () => null }));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useBooks: () => ({
			data: {
				books: [
					makeBook({ id: "b1", title: "Dune", addedAt: 3 }),
					makeBook({ id: "b2", title: "Emma", addedAt: 2 }),
					makeBook({ id: "b3", title: "Ulysses", addedAt: 1 }),
				],
				covers: new Map([["b2", "data:image/png;base64,AAAA"]]),
			},
			isPending: false,
		}),
		useCollections: () =>
			useSyncExternalStore(
				(listener) => {
					collections.listeners.add(listener);
					return () => collections.listeners.delete(listener);
				},
				() => collections.query,
			),
		useCollectionBookIds: (id: string | null) => {
			const query = useSyncExternalStore(
				(listener) => {
					members.listeners.add(listener);
					return () => members.listeners.delete(listener);
				},
				() => members.query,
			);
			return id === "c1" ? query : { data: [], isPending: false };
		},
		useCollectionMemberships: () => ({ data: new Map([["b2", ["c1"]]]), isPending: false }),
		useCreateCollectionWithBooks: () => ({ mutateAsync: createWithBooks, isPending: false }),
		useImportReadingList: () => ({ mutateAsync: importList, reset: () => {}, isPending: false }),
		useSetCollectionDisplay: () => ({ mutate: vi.fn() }),
		useRestoreBooksToCollection: () => ({ mutate: restoreBooks }),
		useDeleteCollection: () => ({ mutate: deleteCollection }),
		useBulkBookActions: () => ({ run: vi.fn() }),
		useEditCollection: () => ({
			mutateAsync: editCollection,
			mutate: editMutate,
			isPending: false,
		}),
	},
}));

type MembersQuery = {
	data: string[];
	isPending: boolean;
	isFetching?: boolean;
	isFetchedAfterMount?: boolean;
};
const C1_MEMBERS: MembersQuery = { data: ["b2"], isPending: false };
const members = vi.hoisted(() => ({
	query: undefined as unknown as MembersQuery,
	listeners: new Set<() => void>(),
}));
members.query = C1_MEMBERS;
const setMembers = (query: MembersQuery) =>
	act(async () => {
		members.query = query;
		for (const listener of members.listeners) listener();
	});

type CollectionsQuery = {
	data: Record<string, unknown>[];
	isPending: boolean;
	isFetching?: boolean;
	isFetchedAfterMount?: boolean;
};
const COLLECTIONS: CollectionsQuery = {
	data: [
		{ id: "c1", name: "Classics", ordered: false, seriesKey: null, sortOrder: 1, bookCount: 1 },
		{ id: "c2", name: "Empty", ordered: false, seriesKey: null, sortOrder: 2, bookCount: 0 },
		{
			id: "s1",
			name: "The Expanse",
			ordered: true,
			seriesKey: normalizeSeriesKey("The Expanse"),
			sortOrder: 3,
			bookCount: 2,
		},
		{
			id: "w1",
			name: "part-7",
			ordered: true,
			seriesKey: null,
			sortOrder: 4,
			bookCount: 0,
			sourceConnectorId: "nas",
			sourcePath: "comics/part-7/",
			watched: true,
		},
	],
	isPending: false,
};
const collections = vi.hoisted(() => ({
	query: undefined as unknown as CollectionsQuery,
	listeners: new Set<() => void>(),
}));
collections.query = COLLECTIONS;
const setCollections = (query: CollectionsQuery) =>
	act(async () => {
		collections.query = query;
		for (const listener of collections.listeners) listener();
	});
const renamedC1 = (fields: Record<string, unknown>) =>
	COLLECTIONS.data.map((c) => (c.id === "c1" ? { ...c, ...fields } : c));

const { default: CollectionBooksPage } = await import("../collection-books-page");
const { collectionImportRequest, usePassImportToLibrary } = await import(
	"../collection-import-request"
);

/** The library's import sheet, as far as these tests see it. */
function LibraryStub() {
	const [isImportOpen, setImportOpen] = useState(false);
	collectionImportRequest.useHandler(() => setImportOpen(true));
	return <p>Library{isImportOpen && " · import sheet open"}</p>;
}

function CollectionPageStub({ id }: { id: string }) {
	usePassImportToLibrary(id);
	return <p>Collection page</p>;
}

let rendered: Rendered;
let router: ReturnType<typeof makeRouter>;

function makeRouter(at: string, through?: string) {
	const root = createRootRoute({ component: () => <Outlet /> });
	const library = createRoute({
		getParentRoute: () => root,
		path: "/tabs/library",
		validateSearch: (s: Record<string, unknown>) => ({ collection: s.collection as string }),
		component: LibraryStub,
	});
	const create = createRoute({
		getParentRoute: () => root,
		path: "/tabs/library/collections/new",
		validateSearch: (s: Record<string, unknown>) => ({ series: s.series === true }),
		component: () => (
			<CollectionBooksPage mode={{ kind: "create", series: create.useSearch().series }} />
		),
	});
	const add = createRoute({
		getParentRoute: () => root,
		path: "/tabs/library/collections/$id/add",
		component: () => <CollectionBooksPage mode={{ kind: "add", id: add.useParams().id }} />,
	});
	const detail = createRoute({
		getParentRoute: () => root,
		path: "/tabs/library/collections/$id",
		component: function Detail() {
			const { id } = detail.useParams() as { id: string };
			return <CollectionPageStub id={id} />;
		},
	});
	const edit = createRoute({
		getParentRoute: () => root,
		path: "/tabs/library/collections/$id/edit",
		component: () => <CollectionBooksPage mode={{ kind: "edit", id: edit.useParams().id }} />,
	});
	window.history.replaceState(null, "", "/tabs/library?collection=c1");
	// With `through`, a real stack the page can go back along, as when opened from that page.
	if (through) {
		const entry = (index: number) => ({
			__TSR_index: index,
			key: `k${index}`,
			__TSR_key: `k${index}`,
		});
		window.history.replaceState(entry(0), "", "/tabs/library?collection=c1");
		window.history.pushState(entry(1), "", through);
		window.history.pushState(entry(2), "", at);
	} else window.history.pushState(null, "", at);
	return createRouter({
		routeTree: root.addChildren([library, create, add, detail, edit]),
		history: createBrowserHistory(),
	});
}

async function open(at: string, through?: string) {
	router = makeRouter(at, through);
	rendered = await render(<RouterProvider router={router} />);
	await flush();
}

const body = () => document.body.textContent ?? "";
const button = (name: string) => {
	const found = [...document.body.querySelectorAll("button")].find(
		(b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === name,
	);
	if (!found) throw new Error(`No button named ${name}`);
	return found;
};
const row = (id: string) =>
	document.body.querySelector(`[data-book-id="${id}"]`) as HTMLButtonElement;
const location = () => router.state.location;

async function type(id: string, text: string) {
	const input = document.getElementById(id) as HTMLInputElement;
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

beforeEach(() => {
	members.query = C1_MEMBERS;
	collections.query = COLLECTIONS;
	createWithBooks.mockClear();
	editCollection.mockClear();
	editMutate.mockClear();
	toastSuccess.mockClear();
});
afterEach(() => rendered.unmount());

describe("CollectionBooksPage", () => {
	it("creates a collection with the picked books and opens it", async () => {
		await open("/tabs/library/collections/new");
		expect(button("Create collection").disabled).toBe(true);
		await type("collection-name", " Sci-fi ");
		await click(row("b3"));
		await click(row("b1"));
		await click(button("Create with 2 books"));

		expect(createWithBooks).toHaveBeenCalledWith({
			name: "Sci-fi",
			bookIds: ["b3", "b1"],
			ordered: false,
			series: false,
		});
		expect(body()).not.toContain("Discard");
		expect(location().pathname).toBe("/tabs/library");
		expect(location().search).toEqual({ collection: "c-new" });
	});

	it("creates an ordered collection and opens its collection page", async () => {
		await open("/tabs/library/collections/new");
		await type("collection-name", "Reading order");
		await click(document.getElementById("collection-ordered") as HTMLElement);
		await click(button("Create collection"));
		expect(createWithBooks).toHaveBeenCalledWith({
			name: "Reading order",
			bookIds: [],
			ordered: true,
			series: false,
		});
		expect(location().pathname).toBe("/tabs/library/collections/c-new");
	});

	it("creates an empty collection from a name alone", async () => {
		await open("/tabs/library/collections/new");
		await type("collection-name", "Later");
		await click(button("Create collection"));
		expect(createWithBooks).toHaveBeenCalledWith({
			name: "Later",
			bookIds: [],
			ordered: false,
			series: false,
		});
	});

	it("creates from the keyboard's action key, which submits the name's form", async () => {
		await open("/tabs/library/collections/new");
		await type("collection-name", "Later");
		const form = document.getElementById("collection-name")?.closest("form") as HTMLFormElement;
		await act(async () => {
			form.requestSubmit();
		});
		await flush();
		expect(createWithBooks).toHaveBeenCalledWith({
			name: "Later",
			bookIds: [],
			ordered: false,
			series: false,
		});
	});

	it("opened as a series, creates a numbered series and leaves without asking when untouched", async () => {
		await open("/tabs/library/collections/new?series=true");
		expect(body()).toContain("New series");
		await type("collection-name", "Dune");
		await click(row("b1"));
		await click(button("Create with 1 book"));
		expect(createWithBooks).toHaveBeenCalledWith({
			name: "Dune",
			bookIds: ["b1"],
			ordered: true,
			series: true,
		});
	});

	it("tells the user a new series under an existing series' name joins that series", async () => {
		await open("/tabs/library/collections/new?series=true");
		await type("collection-name", "the expanse ");
		expect(body()).toContain("The Expanse is already a series. Your picks are added to it.");
		await click(row("b1"));
		expect(() => button("Add to The Expanse")).not.toThrow();
		await type("collection-name", "Leviathan");
		expect(body()).not.toContain("already a series");
	});

	it("As series turns a new collection into a series", async () => {
		await open("/tabs/library/collections/new");
		await click(document.getElementById("collection-series") as HTMLElement);
		expect(body()).toContain("also found from book metadata");
		await type("collection-name", "Foundation");
		await click(button("Create series"));
		expect(createWithBooks).toHaveBeenCalledWith({
			name: "Foundation",
			bookIds: [],
			ordered: true,
			series: true,
		});
	});

	it("opened as a series and left untouched, Cancel leaves without a prompt", async () => {
		await open("/tabs/library/collections/new?series=true");
		await click(button("Cancel"));
		expect(body()).not.toContain("Discard");
	});

	it("opened as a series, has no As series or Keep in order switch and no Not in a collection chip", async () => {
		await open("/tabs/library/collections/new?series=true");
		expect(document.getElementById("collection-series")).toBeNull();
		expect(document.getElementById("collection-ordered")).toBeNull();
		expect(body()).not.toContain("Not in a collection");
	});

	it("a new collection keeps its own form: Keep in order, As series and the Not in a collection chip", async () => {
		await open("/tabs/library/collections/new");
		expect(body()).toContain("New collection");
		expect(document.getElementById("collection-ordered")).not.toBeNull();
		expect(document.getElementById("collection-series")).not.toBeNull();
		expect(body()).toContain("Not in a collection");
		await click(document.getElementById("collection-series") as HTMLElement);
		// A series is always numbered, so the switch goes rather than sitting greyed out.
		expect(document.getElementById("collection-ordered")).toBeNull();
	});

	it("ticking and unticking As series leaves a new collection clean and unordered", async () => {
		await open("/tabs/library/collections/new");
		const asSeries = document.getElementById("collection-series") as HTMLElement;
		await click(asSeries);
		await click(asSeries);
		expect(document.getElementById("collection-ordered")?.getAttribute("aria-checked")).toBe(
			"false",
		);
		await click(button("Cancel"));
		expect(body()).not.toContain("Discard");
	});

	it("asks about changes, not picks, when only Keep in order was switched on", async () => {
		await open("/tabs/library/collections/new");
		await click(document.getElementById("collection-ordered") as HTMLElement);
		await click(button("Cancel"));
		expect(body()).toContain("Discard changes?");
		await click(button("Keep editing"));
	});

	it("adds picks to a collection, with its members locked", async () => {
		await open("/tabs/library/collections/c1/add");
		expect(body()).toContain("Add to Classics");
		expect(row("b2").disabled).toBe(true);
		expect(row("b2").textContent).toContain("In Classics");
		expect(button("Add books").disabled).toBe(true);
		await click(row("b1"));
		await click(button("Add 1 book"));

		expect(editCollection).toHaveBeenCalledWith({
			id: "c1",
			edit: { name: undefined, ordered: undefined, add: ["b1"], remove: [] },
		});
		expect(location().pathname).toBe("/tabs/library");
	});

	it("asks before dropping picks, and Keep editing stays", async () => {
		await open("/tabs/library/collections/c2/add");
		await click(row("b1"));
		await click(button("Cancel"));
		expect(body()).toContain("Discard 1 pick?");
		await click(button("Keep editing"));
		expect(location().pathname).toBe("/tabs/library/collections/c2/add");
		expect(editCollection).not.toHaveBeenCalled();
	});

	it("lists the collection's own books first while editing it", async () => {
		await open("/tabs/library/collections/c1/edit");
		const ids = [...document.body.querySelectorAll<HTMLElement>("[data-book-id]")].map(
			(el) => el.dataset.bookId,
		);
		expect(ids).toEqual(["b2", "b1", "b3"]);
	});

	it("waits for the members' refetch before seeding the edit form (LESE-402)", async () => {
		members.query = {
			data: ["b2"],
			isPending: false,
			isFetching: true,
			isFetchedAfterMount: false,
		};
		await open("/tabs/library/collections/c1/edit");
		expect(document.body.querySelector("[data-book-id]")).toBeNull();
		await setMembers({
			data: ["b2", "b3"],
			isPending: false,
			isFetching: false,
			isFetchedAfterMount: true,
		});
		expect(row("b2").getAttribute("aria-pressed")).toBe("true");
		expect(row("b3").getAttribute("aria-pressed")).toBe("true");
		expect(button("Save").disabled).toBe(true);
	});

	it("keeps the form and its picks through a members refetch while editing", async () => {
		members.query = { data: ["b2"], isPending: false, isFetchedAfterMount: false };
		await open("/tabs/library/collections/c1/edit");
		await type("collection-name", "Renamed");
		await click(row("b1"));
		await setMembers({
			data: ["b2"],
			isPending: false,
			isFetching: true,
			isFetchedAfterMount: false,
		});
		expect(row("b1").getAttribute("aria-pressed")).toBe("true");
		expect((document.getElementById("collection-name") as HTMLInputElement).value).toBe("Renamed");
	});

	it("takes members that arrive later while the picks are untouched, and keeps picks once changed", async () => {
		await open("/tabs/library/collections/c1/edit");
		await setMembers({ data: ["b2", "b3"], isPending: false });
		expect(row("b3").getAttribute("aria-pressed")).toBe("true");
		expect(button("Save").disabled).toBe(true);
		await click(row("b1"));
		await setMembers({ data: ["b2"], isPending: false });
		expect(row("b1").getAttribute("aria-pressed")).toBe("true");
		expect(row("b3").getAttribute("aria-pressed")).toBe("false");
		await click(button("Save"));
		expect(editCollection).toHaveBeenCalledWith(
			expect.objectContaining({ edit: expect.objectContaining({ add: ["b1"], remove: [] }) }),
		);
	});

	it("waits for the collections' refetch before seeding the edit form (LESE-406)", async () => {
		collections.query = { ...COLLECTIONS, isFetching: true, isFetchedAfterMount: false };
		await open("/tabs/library/collections/c1/edit");
		expect(document.getElementById("collection-name")).toBeNull();
		await setCollections({
			data: renamedC1({ name: "Classics (renamed)", ordered: true }),
			isPending: false,
			isFetching: false,
			isFetchedAfterMount: true,
		});
		expect((document.getElementById("collection-name") as HTMLInputElement).value).toBe(
			"Classics (renamed)",
		);
		expect(button("Save").disabled).toBe(true);
	});

	it("takes another device's change to fields left alone, so Save never writes the stale value back (LESE-406)", async () => {
		await open("/tabs/library/collections/c1/edit");
		await setCollections({
			data: renamedC1({ name: "Renamed elsewhere", description: "From the phone" }),
			isPending: false,
		});
		expect((document.getElementById("collection-name") as HTMLInputElement).value).toBe(
			"Renamed elsewhere",
		);
		expect(button("Save").disabled).toBe(true);
		await click(document.getElementById("collection-ordered") as HTMLElement);
		await setCollections({
			data: renamedC1({ name: "Renamed again", description: "From the phone" }),
			isPending: false,
		});
		await click(button("Save"));
		expect(editCollection).toHaveBeenCalledWith({
			id: "c1",
			edit: expect.objectContaining({ name: undefined, description: undefined, ordered: true }),
		});
	});

	it("keeps a name the user typed when the collection changes elsewhere", async () => {
		await open("/tabs/library/collections/c1/edit");
		await type("collection-name", "Mine");
		await setCollections({ data: renamedC1({ name: "Theirs" }), isPending: false });
		expect((document.getElementById("collection-name") as HTMLInputElement).value).toBe("Mine");
		await click(button("Save"));
		expect(editCollection).toHaveBeenCalledWith({
			id: "c1",
			edit: expect.objectContaining({ name: "Mine" }),
		});
	});

	it("edits name, order and members in one save", async () => {
		await open("/tabs/library/collections/c1/edit");
		expect(row("b2").getAttribute("aria-pressed")).toBe("true");
		expect(button("Save").disabled).toBe(true);
		await type("collection-name", "Old books");
		await click(document.getElementById("collection-ordered") as HTMLElement);
		await click(row("b2"));
		await click(row("b3"));
		await click(button("Save"));

		expect(editCollection).toHaveBeenCalledWith({
			id: "c1",
			edit: { name: "Old books", ordered: true, add: ["b3"], remove: ["b2"] },
		});
		const [message, options] = toastSuccess.mock.calls[0] as [
			string,
			{ action: { label: string; onClick: () => void } },
		];
		expect(message).toBe("Removed 1 book from Old books");
		expect(options.action.label).toBe("Undo");
		options.action.onClick();
		expect(restoreBooks).toHaveBeenCalledWith({
			collection: expect.objectContaining({ id: "c1" }),
			bookIds: ["b2"],
		});
	});

	it("deletes the collection from the bottom of its edit form, books kept unless ticked (LESE-370)", async () => {
		await open("/tabs/library/collections/c1/edit");
		await click(button("Delete collection"));
		expect(body()).toContain("Delete collection?");
		expect(body()).toContain("Also delete its 1 book");
		expect(body()).toContain("Its books stay in your library.");
		await click(button("Delete"));
		await flush();
		expect(deleteCollection).toHaveBeenCalledWith("c1");
		expect(router.state.location.pathname).toBe("/tabs/library");
	});

	it("stops watching a folder from the edit form's switch", async () => {
		await open("/tabs/library/collections/w1/edit");
		await click(document.getElementById("collection-watch") as HTMLElement);
		await click(button("Save"));
		await flush();
		expect(unwatchFolder).toHaveBeenCalledWith("w1");
		expect(watchFolder).not.toHaveBeenCalled();
	});

	it("offers Stream all in the edit form of a storage collection only, for its own books (LESE-426)", async () => {
		await open("/tabs/library/collections/w1/edit");
		expect(document.querySelector('[data-testid="stream-all-row"]')?.textContent).toBe(
			"Stream all row for w1: ",
		);
		rendered.unmount();
		await open("/tabs/library/collections/c1/edit");
		expect(document.querySelector('[data-testid="stream-all-row"]')).toBeNull();
	});

	it("scrolls the book list in its own box while editing, so Delete stays in reach, and not while adding (LESE-426)", async () => {
		await open("/tabs/library/collections/c1/edit");
		const list = document.querySelector<HTMLElement>('[data-testid="book-selection"]');
		expect(list?.className).toContain("overflow-y-auto");
		expect(list?.className).toMatch(/max-h-/);
		const del = button("Delete collection");
		expect(
			list && list.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		rendered.unmount();
		await open("/tabs/library/collections/c1/add");
		expect(
			document.querySelector<HTMLElement>('[data-testid="book-selection"]')?.className,
		).not.toContain("overflow-y-auto");
	});

	it("names the collection or series it edits in the header (LESE-429)", async () => {
		await open("/tabs/library/collections/c1/edit");
		expect(document.querySelector("h1")?.textContent).toBe("Edit “Classics”");
		rendered.unmount();
		await open("/tabs/library/collections/s1/edit");
		expect(document.querySelector("h1")?.textContent).toBe("Edit “The Expanse”");
	});

	it("names the collection while the form loads, never a generic title first (LESE-421.2)", async () => {
		members.query = { data: ["b2"], isPending: true };
		await open("/tabs/library/collections/c1/edit");
		expect(document.querySelector("[data-book-id]")).toBeNull();
		expect(document.querySelector("h1")?.textContent).toBe("Edit “Classics”");
		rendered.unmount();
		const loaded = collections.query;
		collections.query = { data: [], isPending: true };
		await open("/tabs/library/collections/c1/edit");
		expect(document.body.textContent).not.toContain("Edit collection");
		expect(document.querySelector("h1")).toBeNull();
		collections.query = loaded;
	});

	it("shows a collection as one card with a description, then toasts with Show and no Undo", async () => {
		await open("/tabs/library/collections/c1/edit");
		await click(button("As one card"));
		expect(body()).toContain("its books leave the library list and stay findable by search");
		const area = document.getElementById("collection-description") as HTMLTextAreaElement;
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
				area,
				"The city books.",
			);
			area.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await click(button("Save"));

		expect(editCollection).toHaveBeenCalledWith({
			id: "c1",
			edit: expect.objectContaining({ display: "card", description: "The city books." }),
		});
		const [message, options] = toastSuccess.mock.calls[0] as [
			string,
			{ action: { label: string; onClick: () => void } },
		];
		expect(message).toContain("Shown as one card");
		expect(options.action.label).toBe("Show");
		expect(options).not.toHaveProperty("secondAction");
	});

	it("a save that leaves the display alone sends no display and raises no toast", async () => {
		await open("/tabs/library/collections/c1/edit");
		await type("collection-name", "Old books");
		await click(button("Save"));
		const [call] = editCollection.mock.calls[0] as [{ edit: Record<string, unknown> }];
		expect(call.edit.display).toBeUndefined();
		expect(call.edit.description).toBeUndefined();
		expect(toastSuccess).not.toHaveBeenCalled();
	});

	it("picks a member's cover as the collection's picture and saves it", async () => {
		await open("/tabs/library/collections/c1/edit");
		expect(button("Covers of the first books").getAttribute("aria-pressed")).toBe("true");
		await click(button("Cover of Emma"));
		expect(button("Cover of Emma").getAttribute("aria-pressed")).toBe("true");
		await click(button("Save"));
		expect(editCollection).toHaveBeenCalledWith({
			id: "c1",
			edit: expect.objectContaining({ cover: { kind: "book", bookId: "b2" } }),
		});
	});

	it("a save that leaves the picture alone sends no cover", async () => {
		await open("/tabs/library/collections/c1/edit");
		await type("collection-name", "Old books");
		await click(button("Save"));
		const [call] = editCollection.mock.calls[0] as [{ edit: Record<string, unknown> }];
		expect(call.edit.cover).toBeUndefined();
	});

	it("an uploaded SVG is refused with a reason and changes nothing", async () => {
		await open("/tabs/library/collections/c1/edit");
		const input = document.querySelector(
			'[data-testid="collection-cover-file"]',
		) as HTMLInputElement;
		const svg = new File(["<svg onload=alert(1)/>"], "cover.png", { type: "image/png" });
		await act(async () => {
			Object.defineProperty(input, "files", { value: [svg], configurable: true });
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});
		await flush();
		expect(document.querySelector('[role="alert"]')?.textContent).toBe(
			"Use a JPEG, PNG, WebP or GIF image.",
		);
		expect(button("Covers of the first books").getAttribute("aria-pressed")).toBe("true");
	});

	it("names the typed name in Import new files while a rename is unsaved", async () => {
		await open("/tabs/library/collections/c1/edit");
		expect(body()).toContain("They land in Classics");
		await type("collection-name", "Old books");
		expect(body()).toContain("They land in Old books");
		expect(body()).not.toContain("They land in Classics");
	});

	it("imports a reading list from New collection and opens it in its place, typed name or not", async () => {
		await open("/tabs/library/collections/new");
		await type("collection-name", "Draft");
		await click(
			button(
				"Import reading orderPaste a list, load a link or pick a .cbl, as an ordered collection",
			),
		);
		expect(importList).not.toHaveBeenCalled();
		expect(button("Create from reading list").dataset.initialName).toBe("Draft");
		await click(button("Create from reading list"));
		await flush();
		expect(importList).toHaveBeenCalledWith({ name: "Marvel part 7", entries: [] });
		expect(body()).not.toContain("Discard");
		expect(location().pathname).toBe("/tabs/library/collections/rl1");
		expect(toastSuccess).toHaveBeenCalledWith(
			"Marvel part 7: 1 of 2 issues in your library",
			expect.anything(),
		);
	});

	it("offers no reading list import when opened as a series or for an existing collection", async () => {
		await open("/tabs/library/collections/new?series=true");
		expect(body()).not.toContain("Import reading order");
		rendered.unmount();
		await open("/tabs/library/collections/c1/edit");
		expect(body()).not.toContain("Import reading order");
	});

	it("leaves for the library's import sheet from Import new files", async () => {
		await open("/tabs/library/collections/c2/add");
		await click(button("Import new filesThey land in Empty"));
		await flush();
		expect(location().pathname).toBe("/tabs/library");
		expect(body()).toContain("import sheet open");
	});

	it("opens the import from a collection's own page, showing that collection (LESE-426)", async () => {
		await open("/tabs/library/collections/c2/add", "/tabs/library/collections/c2");
		await click(button("Import new filesThey land in Empty"));
		await flush();
		expect(location().pathname).toBe("/tabs/library");
		expect(location().search).toEqual({ collection: "c2" });
		expect(body()).toContain("import sheet open");
	});
});
