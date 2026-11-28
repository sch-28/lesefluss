import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MembershipDetail } from "@/services/db/queries/collections";
import type { Book, CollectionEntry } from "@/services/db/schema";
import {
	ReaderCollectionContext,
	readerCollectionParam,
	rememberCollection,
} from "@/services/reader-collection";
import { makeBook } from "@/test/book-fixture";
import { flush, type Rendered, render } from "@/test/render";

const navigate = vi.fn();
const state = vi.hoisted(() => ({
	details: new Map<string, unknown[]>(),
	members: new Map<string, unknown[]>(),
	entries: new Map<string, unknown[]>(),
	books: [] as unknown[],
	booksEnabled: [] as boolean[],
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@/services/db/hooks", () => {
	const done = (data: unknown) => ({ data, isPending: false });
	return {
		queryHooks: {
			useMembershipDetails: () => done(state.details),
			useCollectionMembers: (id: string | null) =>
				done(id ? (state.members.get(id) ?? []) : undefined),
			useCollectionEntries: (id: string | null) =>
				done(id ? (state.entries.get(id) ?? []) : undefined),
			useBooks: ({ enabled = true }: { enabled?: boolean } = {}) => {
				state.booksEnabled.push(enabled);
				return done(enabled ? { books: state.books, covers: new Map() } : undefined);
			},
		},
	};
});

const { useCollectionNext, useIsAtBookEnd } = await import("../collection-next");
const { CollectionNextCard, CollectionNextPage } = await import("../collection-next-offer");

const detail = (collectionId: string, name: string, ordered = true): MembershipDetail => ({
	collectionId,
	name,
	ordered,
	isSeries: false,
	isCard: false,
	number: null,
});
const member = (collectionId: string, bookId: string, seriesIndex: number) => ({
	collectionId,
	bookId,
	seriesIndex,
	position: null,
	deleted: false,
	updatedAt: 1,
});
const entry = (collectionId: string, id: string, seriesIndex: number): CollectionEntry => ({
	id,
	collectionId,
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

function Offer({ book, isShown = true }: { book: Book; isShown?: boolean }) {
	const offer = useCollectionNext(book);
	return offer ? <CollectionNextCard offer={offer} isShown={isShown} /> : <p>no offer</p>;
}
function OfferPage({ book, onBack }: { book: Book; onBack: () => void }) {
	const offer = useCollectionNext(book);
	return offer ? <CollectionNextPage offer={offer} onBack={onBack} /> : null;
}

const a = makeBook({ id: "a", title: "Mort" });
const b = makeBook({ id: "b", title: "Reaper Man" });
const c = makeBook({ id: "c", title: "Soul Music" });
let view: Rendered | undefined;
const show = async (ui: React.ReactElement, openedFrom?: string) => {
	view = await render(
		<ReaderCollectionContext.Provider value={openedFrom}>{ui}</ReaderCollectionContext.Provider>,
	);
	await flush();
	return view;
};
const button = (name: string) =>
	[...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
		(el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() === name,
	);

beforeEach(() => {
	localStorage.clear();
	navigate.mockClear();
	state.booksEnabled = [];
	state.books = [a, b, c];
	state.details = new Map([["a", [detail("death", "Death"), detail("fav", "Favourites")]]]);
	state.members = new Map([
		["death", [member("death", "a", 1), member("death", "b", 3)]],
		["fav", [member("fav", "c", 1), member("fav", "a", 2)]],
	]);
	state.entries = new Map([["death", [entry("death", "x", 2)]]]);
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("next in the collection at the end of a book (LESE-268.2)", () => {
	it("names the collection it was opened from and its next book, skipping a missing entry", async () => {
		await show(<Offer book={a} />, "death");
		expect(view?.text()).toContain("Next in Death");
		expect(view?.text()).toContain("#2 Entry x is not in your library.");
		expect(view?.text()).toContain("#3 Reaper Man");
		expect(navigate).not.toHaveBeenCalled();
		await act(async () => button("Read the next one here")?.click());
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/reader/$id",
			params: { id: "b" },
			search: { collection: "death" },
			replace: true,
		});
	});

	it("switches to the book's other ordered collection and remembers it for a direct open", async () => {
		await show(<Offer book={a} />, "death");
		await act(async () => button("Next in Favourites")?.click());
		expect(view?.text()).toContain("End of Favourites");
		expect(view?.text()).toContain("That was the last book in Favourites.");
		await act(async () => button("Open collection")?.click());
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/library/collections/$id",
			params: { id: "fav" },
		});
		view?.unmount();
		await show(<Offer book={a} />);
		expect(view?.text()).toContain("End of Favourites");
	});

	it("names the collection it was opened from over the remembered and the first one", async () => {
		rememberCollection("a", "death");
		await show(<Offer book={a} />, "fav");
		expect(view?.text()).toContain("End of Favourites");
		expect(button("Next in Death")).toBeDefined();
	});

	it("a direct open uses the collection last read in, else the first ordered one", async () => {
		await show(<Offer book={a} />);
		expect(view?.text()).toContain("Next in Death");
		view?.unmount();
		rememberCollection("a", "fav");
		await show(<Offer book={a} />);
		expect(view?.text()).toContain("End of Favourites");
	});

	it("offers nothing outside an ordered collection or for a serial's chapter", async () => {
		state.details = new Map([["a", [detail("loose", "Loose", false)]]]);
		await show(<Offer book={a} />);
		expect(view?.text()).toBe("no offer");
		view?.unmount();
		state.details = new Map([["a", [detail("death", "Death")]]]);
		await show(<Offer book={{ ...a, seriesId: "s1" }} />);
		expect(view?.text()).toBe("no offer");
		expect(
			state.booksEnabled.every((enabled) => !enabled),
			"no library read",
		).toBe(true);
	});

	it("the card hides until the reader leaves the end", async () => {
		await show(<Offer book={a} />, "death");
		await act(async () => button("Hide")?.click());
		expect(view?.container.querySelector("[data-testid=collection-next]")).toBeNull();
		await view?.rerender(
			<ReaderCollectionContext.Provider value="death">
				<Offer book={a} isShown={false} />
			</ReaderCollectionContext.Provider>,
		);
		await view?.rerender(
			<ReaderCollectionContext.Provider value="death">
				<Offer book={a} isShown />
			</ReaderCollectionContext.Provider>,
		);
		expect(view?.container.querySelector("[data-testid=collection-next]")).not.toBeNull();
	});

	it("the page after the last page goes back on request", async () => {
		const onBack = vi.fn();
		await show(<OfferPage book={a} onBack={onBack} />, "death");
		expect(view?.container.querySelector("[data-testid=collection-next-page]")).not.toBeNull();
		await act(async () => button("Back to the last page")?.click());
		expect(onBack).toHaveBeenCalledOnce();
		expect(navigate).not.toHaveBeenCalled();
	});
});

describe("the end of a text book", () => {
	function fakes(wordCount: number) {
		let last = 0;
		const moved = new Set<() => void>();
		const view = {
			api: { visibleWords: () => ({ first: 0, last }) },
			onMoved: (fn: () => void) => {
				moved.add(fn);
				return () => moved.delete(fn);
			},
		};
		const session = {
			controller: { subscribe: () => () => {} },
			renderer: { model: { wordChars: new Array(wordCount) } },
		};
		const moveTo = (word: number) => {
			last = word;
			for (const fn of moved) fn();
		};
		return { view, session, moveTo };
	}
	function AtEnd({ f, isOn }: { f: ReturnType<typeof fakes>; isOn: boolean }) {
		const isAtEnd = useIsAtBookEnd(f.view as never, f.session as never, isOn);
		return <p>{isAtEnd ? "end" : "not end"}</p>;
	}

	it("is at the end once the last word shows, and only while watched", async () => {
		const f = fakes(100);
		view = await render(<AtEnd f={f} isOn />);
		expect(view.text()).toBe("not end");
		await act(async () => f.moveTo(99));
		expect(view.text()).toBe("end");
		await view.rerender(<AtEnd f={f} isOn={false} />);
		expect(view.text()).toBe("not end");
	});
});

describe("the reader's collection param", () => {
	it("takes a short string only", () => {
		expect(readerCollectionParam("c1")).toBe("c1");
		expect(readerCollectionParam("")).toBeUndefined();
		expect(readerCollectionParam(7)).toBeUndefined();
		expect(readerCollectionParam("x".repeat(65))).toBeUndefined();
	});
});
