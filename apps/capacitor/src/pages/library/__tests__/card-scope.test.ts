import { describe, expect, it } from "vitest";
import type {
	CollectionWithCount,
	MembershipDetail,
} from "../../../services/db/queries/collections";
import { makeBook } from "../../../test/book-fixture";
import { cardHint, scopeCards } from "../card-scope";
import { applyLibraryView, buildLibraryItems, itemId } from "../sort-filter";

const collection = (id: string, name: string, display: string | null): CollectionWithCount => ({
	id,
	name,
	sortOrder: 0,
	ordered: true,
	seriesKey: null,
	view: null,
	display,
	description: null,
	coverBookId: null,
	coverImage: null,
	sourceConnectorId: null,
	sourcePath: null,
	watched: false,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
	bookCount: 0,
});
const detail = (c: CollectionWithCount, number: number | null): MembershipDetail => ({
	collectionId: c.id,
	name: c.name,
	ordered: c.ordered,
	isSeries: false,
	isCard: c.display === "card",
	number,
});

const discworld = collection("dw", "Discworld", "card");
const favourites = collection("fav", "Favourites", null);
const books = [
	makeBook({ id: "a", title: "Mort", status: "finished", tags: '["fantasy"]' }),
	makeBook({ id: "b", title: "Sourcery" }),
	makeBook({ id: "c", title: "Dune" }),
];
const items = buildLibraryItems(books, [], new Map());
const memberships = new Map([
	["a", [detail(discworld, 4)]],
	["b", [detail(favourites, null), detail(discworld, 5)]],
	["c", [detail(favourites, null)]],
]);
const scope = (mode: { searching: boolean; filtering: boolean }) =>
	scopeCards(items, [discworld, favourites], memberships, mode);
const ids = (list: ReturnType<typeof scope>["items"]) => list.map(itemId).sort();

describe("scopeCards", () => {
	it("unnarrowed, a card stands in for its books and counts them as hidden", () => {
		const s = scope({ searching: false, filtering: false });
		expect(ids(s.items)).toEqual(["c", "dw"]);
		expect(s.hiddenCount).toBe(2);
		expect(s.cardCount).toBe(1);
		const card = s.items.find((i) => i.kind === "collection");
		expect(card?.kind === "collection" && card.books.map((b) => b.id)).toEqual(["a", "b"]);
		expect(card?.kind === "collection" && card.finished).toBe(1);
		expect(s.inCollection.size).toBe(0);
	});

	it("a search flattens the cards: their books show, named, and a card matches by its name", () => {
		const s = scope({ searching: true, filtering: false });
		expect(ids(s.items)).toEqual(["a", "b", "c", "dw"]);
		expect(s.hiddenCount).toBe(0);
		expect(s.inCollection.get("a")).toBe("In Discworld #4");
		expect(s.inCollection.get("b")).toBe("In Discworld #5");
		expect(s.inCollection.has("c")).toBe(false);

		const byName = applyLibraryView(s.items, { filter: {}, sortBy: "title", search: "disc" });
		expect(byName.map(itemId)).toEqual(["dw"]);
		const byBook = applyLibraryView(s.items, { filter: {}, sortBy: "title", search: "mort" });
		expect(byBook.map(itemId)).toEqual(["a"]);
	});

	it("a filter shows the matching books only, never a card", () => {
		const s = scope({ searching: false, filtering: true });
		expect(ids(s.items)).toEqual(["a", "b", "c"]);
		expect(s.inCollection.get("a")).toBe("In Discworld #4");
	});

	it("without a card collection the items pass through", () => {
		const s = scopeCards(items, [favourites], memberships, { searching: false, filtering: false });
		expect(ids(s.items)).toEqual(["a", "b", "c"]);
		expect(s.hiddenCount).toBe(0);
	});

	it("a card with no book in the library still shows, empty", () => {
		const empty = collection("e", "Wishlist", "card");
		const s = scopeCards(items, [empty], new Map(), { searching: false, filtering: false });
		const card = s.items.find((i) => i.kind === "collection");
		expect(card?.kind === "collection" && card.books).toEqual([]);
	});
});

describe("a card's cover stack (LESE-367)", () => {
	it("follows the collection's order, not the library's, unnumbered books last", () => {
		const order = new Map([
			["a", [detail(discworld, 2)]],
			["b", [detail(discworld, null)]],
			["c", [detail(discworld, 1)]],
		]);
		const s = scopeCards(items, [discworld], order, { searching: false, filtering: false });
		const card = s.items.find((i) => i.kind === "collection");
		expect(card?.kind === "collection" && card.books.map((b) => b.id)).toEqual(["c", "a", "b"]);
	});
});

describe("cardHint", () => {
	it("counts the books the list shows and the ones the cards hold", () => {
		const items = buildLibraryItems([makeBook({ id: "a" }), makeBook({ id: "b" })], [], new Map());
		expect(cardHint(items, 80, 1)).toBe("2 books · 80 more inside 1 collection card");
		expect(cardHint(items.slice(0, 1), 3, 2)).toBe("1 book · 3 more inside 2 collection cards");
		expect(cardHint([], 105, 1)).toBe("105 books inside 1 collection card");
	});
});
