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
	stats: undefined as unknown,
	statsAsked: [] as string[],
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
			useBookCover: () => done(null),
			useStatsBook: (id: string) => {
				state.statsAsked.push(id);
				return state.stats ? done(state.stats) : { data: undefined, isPending: true };
			},
		},
	};
});

const { useCollectionNext, useTextEnd } = await import("../collection-next");
const { BookEndBlock, BookEndPage, wheelsBack } = await import("../book-end");

const finish = { isFinished: false, set: vi.fn(), byReading: vi.fn() };
const edits = { rating: null, review: null, rate: vi.fn(), saveReview: vi.fn() };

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
	return offer ? <BookEndBlock end={{ book, finish, edits, offer }} /> : <p>no offer</p>;
}
function OfferPage({ book, onBack }: { book: Book; onBack: () => void }) {
	const offer = useCollectionNext(book);
	return offer ? <BookEndPage end={{ book, finish, edits, offer }} onBack={onBack} /> : null;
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
	state.stats = { sessionCount: 0, totalDurationMs: 0, firstReadAt: null, lastReadAt: null };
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
		expect(view?.text()).toContain("Reaper Man");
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

	it("rating and notes on the end page never turn back", async () => {
		const onBack = vi.fn();
		await show(<OfferPage book={a} onBack={onBack} />, "death");
		const star = button("Rate 4 stars");
		await act(async () => {
			star?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 0 }));
			star?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 0 }));
			star?.click();
			button("Add notes")?.click();
		});
		expect(edits.rate).toHaveBeenCalledWith(8);
		expect(onBack).not.toHaveBeenCalled();
	});
});

describe("the end page (LESE-338)", () => {
	const day = 86_400_000;
	const noon = new Date(2026, 10, 2, 12).getTime();
	const read = (
		sessionCount: number,
		totalDurationMs: number,
		firstReadAt: number,
		lastReadAt: number,
	) => ({
		sessionCount,
		totalDurationMs,
		firstReadAt,
		lastReadAt,
	});

	it("shows the cover's author, the heading and the book's sitting figures", async () => {
		state.stats = read(2, 5_400_000, noon, noon + 2 * day);
		await show(<Offer book={{ ...a, author: "Pratchett, Terry" }} />, "death");
		expect(view?.text()).toContain("Terry Pratchett");
		expect(view?.container.querySelector("h2")?.textContent).toBe("You reached the end");
		const stats = view?.container.querySelector("[data-testid=book-end-stats]");
		expect(stats?.textContent).toBe("1h 30mread2sittings3dstart to end");
	});

	it("counts the days to the finish, but not to a finish from before the first sitting", async () => {
		state.stats = read(1, 3_600_000, noon, noon);
		await show(<Offer book={{ ...a, finishedAt: noon + 4 * day }} />, "death");
		expect(view?.container.querySelector("[data-testid=book-end-stats]")?.textContent).toContain(
			"5dstart to end",
		);
		view?.unmount();
		await show(<Offer book={{ ...a, finishedAt: noon - 9 * day }} />, "death");
		expect(view?.container.querySelector("[data-testid=book-end-stats]")?.textContent).toContain(
			"1dstart to end",
		);
	});

	it("hides the figures of a book without a real sitting, and keeps their height while they load", async () => {
		state.stats = { sessionCount: 0, totalDurationMs: 0, firstReadAt: null, lastReadAt: null };
		await show(<Offer book={a} />, "death");
		expect(view?.container.querySelector("[data-testid=book-end-stats]")).toBeNull();
		view?.unmount();
		state.stats = undefined;
		await show(<Offer book={a} />, "death");
		expect(
			view?.container.querySelector("[data-testid=book-end] div.h-16[aria-hidden]"),
		).not.toBeNull();
	});

	it("offers the next book by its number and opens the collection", async () => {
		state.entries = new Map();
		await show(<Offer book={a} />, "death");
		await act(async () => button("Continue with book 3")?.click());
		expect(navigate).toHaveBeenLastCalledWith(
			expect.objectContaining({ to: "/tabs/reader/$id", params: { id: "b" } }),
		);
		await act(async () => button("Open collection")?.click());
		expect(navigate).toHaveBeenLastCalledWith({
			to: "/tabs/library/collections/$id",
			params: { id: "death" },
		});
	});

	it("names a series as a series", async () => {
		state.details = new Map([["a", [{ ...detail("death", "Death"), isSeries: true }]]]);
		await show(<Offer book={a} />, "death");
		expect(button("Open the series")).toBeDefined();
	});

	it("the page book's end page turns back on a tap beside its content, never from a named control", async () => {
		const onBack = vi.fn();
		await show(<OfferPage book={a} onBack={onBack} />, "death");
		const page = view?.container.querySelector<HTMLElement>("[data-testid=book-end-page]");
		expect(page?.onclick).toBeNull();
		expect(page?.getAttribute("onclick")).toBeNull();
		await act(async () =>
			page?.querySelector<HTMLElement>(":scope > div > [aria-hidden]")?.click(),
		);
		expect(onBack).toHaveBeenCalledOnce();
		await act(async () => button("Mark as finished")?.click());
		expect(onBack).toHaveBeenCalledOnce();
	});
});

describe("wheelsBack", () => {
	it("turns back on a wheel up only at the top, so a tall end page scrolls first", () => {
		expect(wheelsBack(0, -40, 0)).toBe(true);
		expect(wheelsBack(0, -40, 120)).toBe(false);
		expect(wheelsBack(0, 40, 0)).toBe(false);
	});

	it("turns back on a sideways wheel to the left, not on the drift of a vertical scroll", () => {
		expect(wheelsBack(-40, 5, 120)).toBe(true);
		expect(wheelsBack(-3, 40, 120)).toBe(false);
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

	it("asks for the end's figures with the book, before the end shows, so the end page never shifts (LESE-338)", async () => {
		state.statsAsked = [];
		await show(<TextEnd view={{ pagesIn: null, end: null as never, step: vi.fn() }} />, "death");
		expect(state.statsAsked).toContain(a.id);
	});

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

describe("the end's names for a screen reader (LESE-338)", () => {
	it("names each end region and hides the tap-back layer, so nothing is clickable without a role and name", async () => {
		await show(<OfferPage book={a} onBack={() => {}} />, "death");
		const page = document.querySelector("[data-testid=book-end-page]") as HTMLElement;
		expect(page.tagName).toBe("SECTION");
		expect(page.getAttribute("aria-label")).toBe("Next in Death");
		// React's onClick sets no attribute; the tap-back layer is the one full-size box under the content.
		const tapBack = page.querySelector(":scope > div > div.absolute.inset-0");
		expect(tapBack?.getAttribute("aria-hidden")).toBe("true");
		view?.unmount();
		await show(<Offer book={a} />, "death");
		expect(document.querySelector("[data-testid=book-end]")?.getAttribute("aria-label")).toBe(
			"Next in Death",
		);
	});
});
