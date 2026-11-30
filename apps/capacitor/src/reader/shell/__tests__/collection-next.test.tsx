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

const { useCollectionNext, useTextEnd } = await import("../collection-next");
const { BookEndBlock, BookEndPage } = await import("../book-end");

const finish = { isFinished: false, set: vi.fn(), byReading: vi.fn() };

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

function Offer({ book }: { book: Book }) {
	const offer = useCollectionNext(book);
	return offer ? <BookEndBlock end={{ finish, offer }} /> : <p>no offer</p>;
}
function OfferPage({ book, onBack }: { book: Book; onBack: () => void }) {
	const offer = useCollectionNext(book);
	return offer ? <BookEndPage end={{ finish, offer }} onBack={onBack} /> : null;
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
	finish.set.mockClear();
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

	it("the page after the last page goes back on request", async () => {
		const onBack = vi.fn();
		await show(<OfferPage book={a} onBack={onBack} />, "death");
		expect(view?.container.querySelector("[data-testid=book-end-page]")).not.toBeNull();
		await act(async () => button("Back to the last page")?.click());
		expect(onBack).toHaveBeenCalledOnce();
		expect(navigate).not.toHaveBeenCalled();
	});
});

describe("the end of a text book", () => {
	function TextEnd({
		view: shown,
	}: {
		view: { pagesIn: unknown; end: HTMLElement; step: () => void };
	}) {
		return <>{useTextEnd(a, shown as never, true, finish)}</>;
	}

	it("puts the end in the view's end slot: a block in scroll, nothing over the text", async () => {
		const end = document.createElement("div");
		document.body.append(end);
		await show(<TextEnd view={{ pagesIn: null, end, step: vi.fn() }} />, "death");
		expect(
			end.querySelector("[data-testid=book-end] [data-testid=collection-next]"),
		).not.toBeNull();
		expect(end.querySelector("[data-testid=book-end-page]")).toBeNull();
		expect(view?.container.querySelector("[data-testid=book-end]")).toBeNull();
		expect(document.body.innerHTML).not.toContain("fixed");
		end.remove();
	});

	it("in pages it is the page after the last one, whose Back turns the view back", async () => {
		const end = document.createElement("div");
		document.body.append(end);
		const step = vi.fn();
		await show(<TextEnd view={{ pagesIn: () => null, end, step }} />, "death");
		expect(end.querySelector("[data-testid=book-end-page]")).not.toBeNull();
		await act(async () => button("Back to the last page")?.click());
		expect(step).toHaveBeenCalledWith(-1);
		expect(navigate).not.toHaveBeenCalled();
		end.remove();
	});

	it("outside a collection still ends with Mark as finished, and a finished book offers the undo (LESE-327)", async () => {
		state.details = new Map();
		const end = document.createElement("div");
		document.body.append(end);
		await show(<TextEnd view={{ pagesIn: null, end, step: vi.fn() }} />);
		expect(end.querySelector("[data-testid=collection-next]")).toBeNull();
		await act(async () => button("Mark as finished")?.click());
		expect(finish.set).toHaveBeenCalledWith(true);
		view?.unmount();

		finish.isFinished = true;
		await show(<TextEnd view={{ pagesIn: null, end, step: vi.fn() }} />);
		expect(end.textContent).toContain("Finished");
		await act(async () => button("Mark as not finished")?.click());
		expect(finish.set).toHaveBeenCalledWith(false);
		finish.isFinished = false;
		end.remove();
	});

	it("a serial's chapter has no end of its own", async () => {
		const end = document.createElement("div");
		document.body.append(end);
		function SerialEnd() {
			return (
				<>{useTextEnd({ ...a, seriesId: "s1" }, { pagesIn: null, end } as never, true, finish)}</>
			);
		}
		await show(<SerialEnd />, "death");
		expect(end.childElementCount).toBe(0);
		end.remove();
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
