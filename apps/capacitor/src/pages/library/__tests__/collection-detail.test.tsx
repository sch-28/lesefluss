import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionEntry } from "../../../services/db/schema";
import { makeBook } from "../../../test/book-fixture";
import { flush, type Rendered, render } from "../../../test/render";

const navigate = vi.fn();
const reorder = vi.fn();
const state = vi.hoisted(() => ({
	collection: null as Record<string, unknown> | null,
	members: [] as unknown[],
	entries: [] as CollectionEntry[],
	books: [] as ReturnType<typeof makeBook>[],
}));

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	useRouter: () => ({ navigate, history: { back: vi.fn(), canGoBack: () => true } }),
	useCanGoBack: () => true,
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("../../../services/db/hooks", () => {
	const done = (data: unknown) => ({ data, isPending: false, errorUpdateCount: 0 });
	return {
		queryHooks: {
			useCollections: () => done(state.collection ? [state.collection] : []),
			useCollectionMembers: () => done(state.members),
			useCollectionEntries: (id: string | null) => done(id ? state.entries : []),
			useReorderCollection: () => ({ mutate: reorder }),
			useRemoveFromCollection: () => vi.fn(),
		},
	};
});
const sharing = vi.hoisted(() => ({ together: [] as unknown[] }));
vi.mock("../use-collection-sharing", () => ({
	useCollectionSharing: () => ({
		headerAction: null,
		sharedBy: null,
		updateBanner: null,
		sheet: null,
		together: sharing.together,
		togetherActions: [],
		heldShare: null,
	}),
}));
const listPlaces = vi.hoisted(() => ({
	byEntry: new Map<string, unknown>(),
	add: vi.fn(),
	getAccess: vi.fn(),
}));
vi.mock("../use-shared-list-places", () => ({
	useSharedListPlaces: () => ({
		placeOf: (id: string) => listPlaces.byEntry.get(id) ?? null,
		addingId: null,
		add: listPlaces.add,
		getAccess: listPlaces.getAccess,
		sheet: null,
	}),
}));
vi.mock("../../../contexts/ble-context", () => ({ useBLE: () => ({ isConnected: false }) }));
vi.mock("../../../contexts/sync-context", () => ({
	useSyncContext: () => ({ isLoggedIn: false }),
}));
vi.mock("../use-library-items", () => ({
	useLibraryItems: () => ({ books: state.books, covers: new Map(), isLoading: false }),
}));

const reach = vi.hoisted(() => ({ here: false }));
vi.mock("../../../services/connectors/streamed-book", async (original) => ({
	...(await original<typeof import("../../../services/connectors/streamed-book")>()),
	hasStoragePlace: () => true,
	storageReachOf: () => (reach.here ? "here" : "none"),
}));
vi.mock("../../../services/originals", () => ({ canKeepOriginals: () => true }));
const keep = vi.hoisted(() => ({ keepOffline: vi.fn(async () => {}) }));
vi.mock("../keep-offline-row", async (original) => ({
	...(await original<typeof import("../keep-offline-row")>()),
	...keep,
}));

const fingerprint = vi.hoisted(() => ({
	prioritise: vi.fn(async (_ids: readonly string[], _options?: { retry?: boolean }) => {}),
}));
vi.mock("../../../services/connectors/storage-fingerprint-queue", () => ({
	prioritiseFingerprints: fingerprint.prioritise,
}));
vi.mock("../../../components/social/collection-read-card", () => ({
	CollectionReadCards: () => null,
}));

const { default: CollectionDetail } = await import("../collection-detail");
const { collectionImportRequest, slotFromParam, slotToParam, takeImportSlot } = await import(
	"../collection-import-request"
);

const collection = (overrides: Record<string, unknown> = {}) => ({
	id: "c1",
	name: "Discworld",
	sortOrder: 0,
	ordered: true,
	seriesKey: null,
	view: null,
	display: "card",
	description: "The city watch books.",
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
	bookCount: 2,
	...overrides,
});
const member = (bookId: string, seriesIndex: number | null, updatedAt = 1) => ({
	collectionId: "c1",
	bookId,
	seriesIndex,
	position: null,
	deleted: false,
	updatedAt,
});
const entry = (id: string, seriesIndex: number | null): CollectionEntry => ({
	id,
	collectionId: "c1",
	title: `Entry ${id}`,
	author: null,
	bookSeriesName: null,
	bookSeriesNumber: null,
	bookSeriesVolume: null,
	seriesIndex,
	position: null,
	sourceSha256: null,
	linkedBookId: null,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
});

let view: Rendered | undefined;
beforeEach(() => {
	vi.clearAllMocks();
	reach.here = false;
	sharing.together = [];
	fingerprint.prioritise.mockClear();
	listPlaces.byEntry.clear();
	localStorage.clear();
	state.books = [
		makeBook({ id: "a", title: "Guards! Guards!", status: "finished" }),
		makeBook({
			id: "b",
			title: "Men at Arms",
			wordCount: 1000,
			wordPosition: 400 as never,
			firstSittingAt: 5,
		}),
	];
	state.members = [member("a", 1), member("b", 3)];
	state.entries = [entry("x", 2)];
	state.collection = collection();
});
/** The library page, which answers an import request a collection passed on. */
function Library() {
	collectionImportRequest.useHandler(() => {});
	return null;
}
afterEach(async () => {
	view?.unmount();
	(await render(<Library />)).unmount();
	view = undefined;
});

const tiles = () =>
	[
		...document.body.querySelectorAll<HTMLElement>(
			"[data-testid=collection-book], [data-testid=collection-missing]",
		),
	].map((t) => t.getAttribute("aria-label"));
const buttonNamed = (name: string) =>
	[...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
		(b) =>
			(
				b.getAttribute("aria-label") ??
				b.querySelector("span")?.textContent ??
				b.textContent ??
				""
			).trim() === name,
	) as HTMLButtonElement;

describe("a collection entry (LESE-367)", () => {
	it("shows its number once, on the cover, and its title without the file's order number", async () => {
		state.books[0] = { ...state.books[0], title: "001. Guards! Guards!" };
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		const first = document.body.querySelector<HTMLElement>("[data-testid=collection-book]");
		expect(first?.querySelector("[data-testid=entry-number]")?.textContent).toBe("#1");
		expect(first?.textContent).toBe("#1Guards! Guards!");
		expect(first?.textContent).not.toContain("001");
		expect(tiles()[0]).toBe("#1 Guards! Guards!");
	});

	it("reaches Book details and Keep offline in two taps from its menu", async () => {
		reach.here = true;
		state.books[0] = {
			...state.books[0],
			sourceConnectorId: "s1",
			sourcePath: "comics/1.cbz",
			filePath: null,
		};
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		await act(async () => buttonNamed("More for Guards! Guards!").click());
		await flush();
		expect(buttonNamed("Book details")).toBeTruthy();
		await act(async () => buttonNamed("Keep offline").click());
		expect(keep.keepOffline).toHaveBeenCalledWith(
			expect.objectContaining({ id: "a" }),
			expect.anything(),
		);
		await act(async () => buttonNamed("More for Guards! Guards!").click());
		await flush();
		await act(async () => buttonNamed("Book details").click());
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/library/book/$id", params: { id: "a" } });
	});
});

describe("reading a list together with streamed storage books (LESE-389)", () => {
	const streamedBooks = () => {
		state.books = state.books.map((b, i) => ({
			...b,
			positionUnit: "page" as const,
			sourceConnectorId: "s1",
			sourcePath: `comics/${i}.pdf`,
			sourceSha256: i === 0 ? null : "b".repeat(64),
		}));
	};

	it("queues the books without a fingerprint first, so the panel finds them on the server", async () => {
		streamedBooks();
		sharing.together = [{ shareId: "s1", friend: null, state: "active" }];
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		// Opening the page again must not lift a mark on a file that can't be read.
		expect(fingerprint.prioritise.mock.calls).toEqual([[["a"], { retry: false }]]);
		expect(document.body.querySelector("[data-testid=storage-fingerprint-running]")).toBeNull();
	});

	it("queues nothing on a list nobody reads together", async () => {
		streamedBooks();
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		expect(fingerprint.prioritise).not.toHaveBeenCalled();
	});
});

describe("CollectionDetail", () => {
	it("shows its stats, Continue, description and every entry with read state in #N order (AC-1)", async () => {
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		expect(view.container.querySelector("h1")?.textContent).toBe("Discworld");
		expect(view.text()).toContain("Reading order");
		expect(view.container.querySelector("[data-testid=collection-stats]")?.textContent).toContain(
			"1 / 3 read · 1 missing",
		);
		expect(view.container.querySelector("[aria-label='1 of 3 read']")).not.toBeNull();
		expect(view.text()).toContain("The city watch books.");
		expect(view.text()).toContain("Continue #3");
		expect(tiles()).toEqual(["#1 Guards! Guards!", "#2 Entry x", "#3 Men at Arms"]);
		expect(view.container.querySelector("[aria-label=Finished]")).not.toBeNull();
		expect(view.text()).toContain("40%");
	});

	it("shows its description at full width below the hero, not in the column beside the cover (LESE-426)", async () => {
		state.collection = collection({ description: "See https://example.org/order for the list." });
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		const hero = view.container.querySelector("h1")?.closest("section");
		const description = view.container.querySelector("[data-testid=detail-description]");
		expect(description?.textContent).toContain("for the list.");
		expect(hero?.contains(description)).toBe(false);
		expect(description?.querySelector("a")?.getAttribute("href")).toBe("https://example.org/order");
	});

	it("lines up the Entries title with Reorder and the view toggle on one centre line (LESE-426)", async () => {
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		const header = view.container.querySelector("[data-testid=collection-entries] > header");
		expect(header?.className).toContain("items-center");
		expect(header?.className).not.toContain("items-end");
	});

	it("puts entry #1 on top of the cover fan, the last cover drawn (LESE-310)", async () => {
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		const fan = view.container.querySelector("[data-testid=collection-fan]");
		const ids = [...(fan?.children ?? [])].map((c) => c.getAttribute("data-book-id"));
		expect(ids).toEqual(["b", "a"]);
	});

	it("a custom picture replaces the cover fan in the hero", async () => {
		const picture = "data:image/webp;base64,UklGRgAAAABXRUJQ";
		state.collection = collection({ coverImage: picture, coverBookId: null });
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		expect(view.container.querySelector("[data-testid=collection-fan]")).toBeNull();
		const hero = view.container.querySelector("[data-testid=collection-picture]");
		expect(hero?.querySelector("img")?.getAttribute("src")).toBe(picture);
	});

	it("Show in library opens the library filtered to the collection, as the shelf chip does", async () => {
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		await act(async () => buttonNamed("Show in library").click());
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/library", search: { collection: "c1" } });
	});

	it("an import raised from Add books opens in the library, filtered to this collection (LESE-426)", async () => {
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		navigate.mockClear();
		await act(async () => collectionImportRequest.raise());
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/library",
			search: { collection: "c1" },
			replace: true,
		});
	});

	it("Import on a missing entry and on an empty number asks for a file for that place (LESE-432.9)", async () => {
		state.collection = collection({ seriesKey: "saga" });
		state.members = [member("a", 1), member("b", 4)];
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		navigate.mockClear();
		const [missing, gap] = document.body.querySelectorAll<HTMLElement>(
			"[data-testid=collection-missing]",
		);
		await act(async () => gap.click());
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/library",
			search: { collection: "c1" },
			replace: false,
		});
		expect(takeImportSlot()).toEqual({ collectionId: "c1", kind: "number", index: 3 });
		expect(takeImportSlot(), "handed out once").toBeNull();

		await act(async () => missing.click());
		await act(async () => buttonNamed("Import").click());
		expect(takeImportSlot()).toEqual({
			collectionId: "c1",
			kind: "entry",
			entryId: "x",
			index: 2,
		});
	});

	it("an import place survives the storage page's address", () => {
		const entryId = "0123456789abcdef";
		const place = { collectionId: "c1", kind: "entry", entryId, index: null } as const;
		expect(slotFromParam(slotToParam(place), "c1")).toEqual(place);
		const number = { collectionId: "c1", kind: "number", index: 2.5 } as const;
		expect(slotFromParam(slotToParam(number), "c1")).toEqual(number);
		expect(slotFromParam("e-nothex", "c1")).toBeUndefined();
		expect(slotFromParam("n-2", undefined)).toBeUndefined();
	});

	it("a watched storage folder shows no watch box, and Download all sits with the other actions (LESE-426)", async () => {
		reach.here = true;
		state.collection = collection({
			sourceConnectorId: "s3",
			sourcePath: "comics/",
			watched: true,
		});
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		expect(document.body.textContent).not.toContain("Stop watching");
		expect(document.body.textContent).not.toContain("when the app opens");
		expect(document.body.querySelector("[data-testid=collection-offline]")).toBeNull();
		const actions = [
			...document.body.querySelectorAll(
				"[data-testid=detail-actions] button, [data-testid=detail-actions-below] button",
			),
		].map((b) => b.querySelector("span")?.textContent);
		expect(actions.slice(-3)).toEqual(["Show in library", "Add books", "Download all"]);
		view.unmount();
		state.books = state.books.map((b) => ({ ...b, filePath: "kept" }));
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		expect(buttonNamed("Download all")).toBeUndefined();
	});

	it("reorder numbers books and entries together 1..N", async () => {
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		await act(async () => buttonNamed("Reorder").click());
		expect(view.container.querySelector("[data-testid=reorder-hint]")).not.toBeNull();
		await act(async () => buttonNamed("#3 Men at Arms").click());
		await act(async () => buttonNamed("Move up").click());
		expect(reorder).toHaveBeenCalledWith(
			{
				collectionId: "c1",
				order: [{ bookId: "b", seriesIndex: 2, position: null }],
				entries: [{ entryId: "x", seriesIndex: 3, position: null }],
			},
			expect.anything(),
		);
		expect(tiles()).toEqual(["#1 Guards! Guards!", "#2 Men at Arms", "#3 Entry x"]);
	});

	it("an unordered collection lists its books in join order, then its entries without a book, none numbered, continuing the last read", async () => {
		state.collection = collection({ ordered: false, description: null });
		state.books = [
			makeBook({ id: "a", title: "Guards! Guards!", lastRead: 10 }),
			makeBook({ id: "b", title: "Men at Arms", lastRead: 50 }),
		];
		state.members = [member("b", null, 2), member("a", null, 1)];
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		expect(tiles()).toEqual(["Guards! Guards!", "Men at Arms", "Entry x"]);
		expect(view.container.querySelector("[data-testid=collection-reorder]")).toBeNull();
		expect(view.text()).toContain("0 / 3 read");
		const cont = [...document.body.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("Continue"),
		);
		expect(cont?.textContent).toContain("Men at Arms");
	});

	it("opens a book of an ordered collection with the collection, an unordered one without (LESE-268.2)", async () => {
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		const cont = [...document.body.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("Continue"),
		);
		await act(async () => cont?.click());
		expect(navigate).toHaveBeenLastCalledWith(
			expect.objectContaining({ to: "/tabs/reader/$id", search: { collection: "c1" } }),
		);
		view.unmount();
		navigate.mockClear();
		state.collection = collection({ ordered: false });
		state.books = [makeBook({ id: "a", title: "Guards! Guards!", lastRead: 10 })];
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		const again = [...document.body.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("Continue"),
		);
		await act(async () => again?.click());
		expect(navigate).toHaveBeenCalledWith(
			expect.objectContaining({ to: "/tabs/reader/$id", search: {} }),
		);
	});

	it("an unordered collection never read offers Add books", async () => {
		state.collection = collection({ ordered: false });
		state.members = [member("a", null)];
		state.books = [makeBook({ id: "a", title: "Guards! Guards!" })];
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		await act(async () => buttonNamed("Add books").click());
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/library/collections/$id/add",
			params: { id: "c1" },
		});
	});

	it("a deleted collection says so", async () => {
		state.collection = null;
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		expect(view.text()).toContain("That collection no longer exists.");
	});
});

describe("a shared list's place kept in the sender's storage (LESE-368.9)", () => {
	const ADD = { kind: "add", connectionId: "0f0f0f0f", label: "Anna's comics", path: "c/2.cbz" };

	it("offers Add from her connection on the place and in its menu", async () => {
		listPlaces.byEntry.set("x", ADD);
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		expect(tiles()[1]).toBe("#2 Entry x Add from Anna's comics");
		await act(async () => buttonNamed("#2 Entry x Add from Anna's comics").click());
		await flush();
		await act(async () => buttonNamed("Add from Anna's comics").click());
		expect(listPlaces.add).toHaveBeenCalledWith(expect.objectContaining({ id: "x" }), ADD);
	});

	it("says what is missing otherwise, with Get access when no connection binds", async () => {
		listPlaces.byEntry.set("x", { kind: "needs-access" });
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		await act(async () => buttonNamed("List").click());
		expect(view.text()).toContain("Needs access to your friend's storage");
		await act(async () =>
			document.body.querySelector<HTMLElement>("[data-testid=collection-missing]")?.click(),
		);
		await flush();
		expect(buttonNamed("Add from Anna's comics")).toBeUndefined();
		await act(async () => buttonNamed("Get access").click());
		expect(listPlaces.getAccess).toHaveBeenCalled();
	});

	it("names nothing on a place the list keeps no storage for", async () => {
		view = await render(<CollectionDetail id="c1" />);
		await flush();
		expect(tiles()[1]).toBe("#2 Entry x");
		expect(view.text()).toContain("Not in library");
	});
});
