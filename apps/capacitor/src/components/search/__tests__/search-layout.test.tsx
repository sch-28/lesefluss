import { describe, expect, it, vi } from "vitest";
import { EmptyState } from "@/components/empty-state";
import type { SearchResult } from "@/services/search/library-search";
import { flush, render } from "@/test/render";
import { SearchKindChips } from "../search-kind-chips";
import { SearchResultRow } from "../search-result-row";
import { SearchResults } from "../search-results";

vi.mock("@/services/search/text-place", () => ({
	textPlaceKey: (bookId: string, char: number) => ["text-place", bookId, char],
	textPlace: async () => ({ word: 1, chapter: "Two", share: 50 }),
}));

const hit = (kind: SearchResult["kind"]): SearchResult => ({
	kind,
	id: "1",
	bookId: "b",
	bookTitle: "Book",
	title: { text: "a passage long enough to need a second line on a phone", matches: [[2, 9]] },
	sub: null,
	detail: null,
	word: null,
	place: "Chapter One",
	date: null,
});

describe("search layout", () => {
	it("shows a capped count as at least that many on its chip and on All", async () => {
		const r = await render(
			<SearchKindChips
				groups={[
					{ kind: "text", count: 100, isCapped: true, items: [] },
					{ kind: "highlight", count: 2, items: [] },
				]}
				kind={null}
				onKindChange={() => {}}
			/>,
		);
		expect(r.text()).toContain("All102+");
		expect(r.text()).toContain("Text in books100+");
		expect(r.text()).toContain("Highlights and notes2");
		expect(r.text()).not.toContain("Highlights and notes2+");
	});

	it("lets a text hit wrap to two lines so the match stays visible, other kinds stay one line", async () => {
		const r = await render(
			<div>
				<SearchResultRow result={hit("text")} cover={undefined} onOpen={() => {}} />
				<SearchResultRow result={hit("highlight")} cover={undefined} onOpen={() => {}} />
			</div>,
		);
		const [text, highlight] = [...r.container.querySelectorAll("[data-testid=search-result]")];
		expect(text?.querySelector(".line-clamp-2")).not.toBeNull();
		expect(highlight?.querySelector(".line-clamp-2")).toBeNull();
	});

	it("breaks a long unspaced query in an empty state instead of overflowing", async () => {
		const r = await render(<EmptyState title="Nothing found">{`"${"x".repeat(80)}"`}</EmptyState>);
		expect(r.container.querySelector("p")?.className).toContain("wrap-anywhere");
	});

	it("names a library text hit's book on the sub line, leaving the snippet the row's whole width", async () => {
		const result: SearchResult = {
			...hit("text"),
			bookTitle: "A Rather Long Book Title For A Phone",
			place: undefined,
			char: 10,
		};
		const r = await render(<SearchResultRow result={result} cover={undefined} onOpen={() => {}} />);
		await flush();
		const row = r.container.querySelector("[data-testid=search-result]");
		expect(row?.children).toHaveLength(2);
		const [book, separator, place] = [...(row?.children[1].children[1].children ?? [])];
		expect(book?.textContent).toBe("A Rather Long Book Title For A Phone");
		expect(separator?.textContent).toBe(" · ");
		expect(place?.textContent).toBe("Two · 50%");
		expect(book?.className, "LESE-432.6: the title gives way last").not.toContain("shrink-99999");
		expect(place?.className).toContain("shrink-99999");
		expect(
			place?.className,
			"M11: no fixed cap cuts the place while the row has room",
		).not.toContain("max-w");
	});

	it("keeps +n more passages whole in its own slot (M11)", async () => {
		const result: SearchResult = {
			...hit("text"),
			bookTitle: "A Rather Long Book Title For A Phone",
			place: undefined,
			char: 10,
			more: 12,
		};
		const r = await render(<SearchResultRow result={result} cover={undefined} onOpen={() => {}} />);
		await flush();
		const row = r.container.querySelector("[data-testid=search-result]");
		const more = [...(row?.children[1].children[1].children ?? [])].at(-1);
		expect(more?.textContent).toBe("+12 more passages");
		expect(row?.children[1].children[1].textContent).toBe(
			"A Rather Long Book Title For A Phone · Two · 50% · +12 more passages",
		);
		expect(more?.className).toContain("shrink-0");
		expect(more?.className).toContain("whitespace-nowrap");
	});

	it("says Show all N+ for a capped group", async () => {
		const r = await render(
			<SearchResults
				groups={[{ kind: "text", count: 300, isCapped: true, items: [] }]}
				kind={null}
				covers={new Map()}
				onKindChange={() => {}}
				onOpen={() => {}}
			/>,
		);
		expect(r.queryButton("Show all 300+")).not.toBeNull();
	});
});
