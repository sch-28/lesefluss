import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { flush, type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({ isReady: false }));
const book = vi.hoisted(() => ({ current: null as unknown }));
const series = vi.hoisted(() => ({ current: null as unknown }));
const suggestion = vi.hoisted(() => ({
	current: null as { collectionId: string; name: string; index: number } | null,
}));
const chapterJump = vi.hoisted(() => ({
	chapters: [] as { title: string; startWord: number }[],
	writeOutsidePosition: vi.fn(async () => ({ kind: "written" })),
	navigate: vi.fn(),
}));

vi.mock("../../../services/db/hooks", () => ({
	queryHooks: new Proxy(
		{},
		{
			get: (_target, name) => () => {
				if (name === "useBook") return { data: book.current, isPending: false };
				if (name === "useAddNumberedBooks") return { isPending: false, mutate: vi.fn() };
				if (name === "useMembershipDetails") return { data: series.current };
				return { data: undefined, isPending: false, isLoading: false };
			},
		},
	),
}));
vi.mock("../../../contexts/theme-context", async (importActual) => ({
	...(await importActual<typeof import("../../../contexts/theme-context")>()),
	useTheme: () => ({ theme: "dark", isEinkMode: false }),
}));
vi.mock("../use-book-detail-ready", () => ({ useBookDetailReady: () => state.isReady }));
vi.mock("../use-book-series", () => ({
	useAuthorSeriesSuggestion: () => suggestion.current,
}));
vi.mock("../book-actions/use-book-actions", () => ({
	useBookActions: () => ({ open: vi.fn(), overlays: null }),
}));
vi.mock("../book-buddy-read", () => ({
	BookBuddyRead: () => null,
	BUDDY_READ_BLOCKER_TEXT: {},
	StartBuddyReadSheet: () => null,
	buddyReadBlockerFor: () => null,
	pageBuddyReadNote: () => null,
	useBookBuddyRead: () => null,
}));
vi.mock("../../../contexts/book-sync-context", () => ({
	useBookSync: () => ({ activeBookId: null, isTransferring: false }),
}));
vi.mock("../../../contexts/device-library-context", () => ({
	useBookDeviceState: () => ({ isReachable: false, isOnDevice: false }),
}));
vi.mock("../../../contexts/sync-context", () => ({
	useSyncContext: () => ({ isLoggedIn: false }),
}));
vi.mock("../../../hooks/use-book-chapters", () => ({
	useBookChapters: () => ({ chapters: chapterJump.chapters, isResolved: true }),
}));
vi.mock("../../../hooks/use-book-device-actions", () => ({ useBookDeviceActions: () => [] }));
vi.mock("../../../services/db/hooks/use-cloud-storage", () => ({
	useCloudStorage: () => ({ data: undefined }),
	useSyncedFiles: () => ({ data: undefined }),
}));
vi.mock("../../../services/db/queries", () => ({
	queries: { getHighlightsByBook: async () => [] },
}));
vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({
		navigate: chapterJump.navigate,
		history: { back: vi.fn(), canGoBack: () => true },
	}),
	useCanGoBack: () => true,
}));

vi.mock("../../reader/position-write", () => ({
	writeOutsidePosition: chapterJump.writeOutsidePosition,
}));

const { default: BookDetail } = await import("../book-detail");

const detail = (collectionId: string, name: string, number: number | null) => ({
	collectionId,
	name,
	ordered: true,
	isSeries: false,
	isCard: false,
	number,
});
const membership = (details: ReturnType<typeof detail>[]) => new Map([["b1", details]]);

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("BookDetail loading frame", () => {
	it("shows the title, author and a reserved body while the late cards load", async () => {
		state.isReady = false;
		book.current = makeBook({ id: "b1", title: "Middlemarch", author: "George Eliot" });
		view = await render(<BookDetail id="b1" />);
		expect(view.container.querySelector("h1")?.textContent).toBe("Middlemarch");
		expect(view.text()).toContain("George Eliot");
		expect(view.text()).not.toContain("Loading...");
		const reserved = view.container.querySelector<HTMLElement>('[data-testid="reserved-card"]');
		expect(reserved?.style.height).toBe("60vh");
	});

	it("swaps the reserved body for the cards once they are ready, keeping the hero", async () => {
		state.isReady = true;
		book.current = makeBook({ id: "b1", title: "Middlemarch", author: "George Eliot" });
		view = await render(<BookDetail id="b1" />);
		await flush();
		expect(view.container.querySelector("h1")?.textContent).toBe("Middlemarch");
		expect(view.container.querySelector('[data-testid="reserved-card"]')).toBeNull();
	});

	it("shows the series fact as a link, not as plain text", async () => {
		state.isReady = true;
		book.current = makeBook({ id: "b1", title: "Middlemarch" });
		series.current = membership([detail("c1", "Provincial Life", 2)]);
		view = await render(<BookDetail id="b1" />);
		await flush();
		const chip = view.container.querySelector('[data-testid="book-series-chip"]');
		expect(chip?.textContent).toContain("Provincial Life #2");
		expect(chip?.className).toContain("text-primary");
		expect(chip?.className).toMatch(/(^| )underline( |$)/);
		(chip as HTMLElement).click();
		expect(chapterJump.navigate).toHaveBeenCalledWith({
			to: "/tabs/library/collections/$id",
			params: { id: "c1" },
		});
		series.current = null;
	});

	it("names two ordered collections, then +N more that shows the rest, and notes a card", async () => {
		state.isReady = true;
		book.current = makeBook({ id: "b1", title: "Middlemarch" });
		series.current = membership([
			detail("c1", "Provincial Life", 2),
			{ ...detail("u1", "Favourites", null), ordered: false },
			detail("c2", "Victorian novels", null),
			{ ...detail("c3", "Book club", 4), isCard: true },
		]);
		const shown = await render(<BookDetail id="b1" />);
		view = shown;
		await flush();
		const links = () =>
			[
				...shown.container.querySelectorAll(
					"[data-testid^=book-series-chip], [data-testid=book-collection-link]",
				),
			].map((l) => l.textContent);
		expect(links()).toEqual(["Provincial Life #2", "Victorian novels"]);
		expect(view.text()).not.toContain("Favourites");
		expect(view.container.querySelector("[data-testid=book-card-note]")?.textContent).toBe(
			"Listed inside the Book club card",
		);
		await act(async () => shown.getButton("+1 more").click());
		expect(links()).toEqual(["Provincial Life #2", "Victorian novels", "Book club #4"]);
		expect(view.queryButton("+1 more")).toBeNull();
		series.current = null;
	});

	it("keeps the author's series suggestion beside an ordered reading list, not beside a series", async () => {
		state.isReady = true;
		book.current = makeBook({ id: "b1", title: "Middlemarch" });
		suggestion.current = { collectionId: "s1", name: "Provincial Life", index: 3 };
		const suggested = () => view?.container.querySelector("[data-testid=book-series-suggestion]");
		series.current = membership([detail("c2", "Victorian novels", null)]);
		view = await render(<BookDetail id="b1" />);
		await flush();
		expect(suggested()).not.toBeNull();
		view.unmount();
		series.current = membership([{ ...detail("s1", "Provincial Life", 2), isSeries: true }]);
		view = await render(<BookDetail id="b1" />);
		await flush();
		expect(suggested()).toBeNull();
		suggestion.current = null;
		series.current = null;
	});

	it("I9: a chapter jump writes the chapter's first word through the guarded outside write without finishing the book, then opens the reader", async () => {
		state.isReady = true;
		book.current = makeBook({ id: "b1", title: "Middlemarch" });
		chapterJump.chapters = [
			{ title: "Prelude", startWord: 0 },
			{ title: "Finale", startWord: 940 },
		];
		view = await render(<BookDetail id="b1" />);
		await flush();
		const finale = [...view.container.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Finale"),
		);
		finale?.click();
		await flush();
		expect(chapterJump.writeOutsidePosition).toHaveBeenCalledWith(expect.anything(), "b1", 940, {
			stampsFinished: false,
		});
		expect(chapterJump.navigate).toHaveBeenCalledWith({
			to: "/tabs/reader/$id",
			params: { id: "b1" },
		});
		chapterJump.chapters = [];
	});
});
