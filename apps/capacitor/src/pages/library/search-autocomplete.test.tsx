import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../test/render";
import { FACETS, type LibraryFilter } from "./filter-model";
import type { FacetOptions } from "./filter-picker";
import { SearchAutocomplete } from "./search-autocomplete";

const options = {
	...(Object.fromEntries(FACETS.map((f) => [f, []])) as unknown as FacetOptions),
	tags: [{ value: "fantasy", label: "fantasy", count: 2 }],
	status: [{ value: "finished", label: "Finished", count: 1 }],
};

let state: { text: string; filter: LibraryFilter };

function Harness({
	initial = {},
	onSearchEverywhere,
	onEscape,
}: {
	initial?: LibraryFilter;
	onSearchEverywhere?: (query: string) => void;
	onEscape?: () => void;
}) {
	const [text, setText] = useState("");
	const [filter, setFilter] = useState<LibraryFilter>(initial);
	state = { text, filter };
	return (
		<SearchAutocomplete
			value={text}
			onValueChange={setText}
			filter={filter}
			onFilterChange={setFilter}
			options={options}
			onSearchEverywhere={onSearchEverywhere}
			onEscape={onEscape}
		/>
	);
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const input = () => view?.container.querySelector("input") as HTMLInputElement;

function type(value: string) {
	act(() => {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(input(), value);
		input().dispatchEvent(new Event("input", { bubbles: true }));
	});
}

function press(key: string) {
	const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
	act(() => {
		input().dispatchEvent(event);
	});
	return event;
}

describe("SearchAutocomplete", () => {
	it("turns a token into a chip on space and keeps plain text", async () => {
		view = await render(<Harness />);
		type("dune status:finished ");
		expect(state.filter).toEqual({ status: { in: ["finished"], out: [] } });
		expect(state.text).toBe("dune ");
	});

	it("commits on Enter, and a picked value suggestion becomes a chip", async () => {
		view = await render(<Harness />);
		type("-tag:fantasy");
		press("Enter");
		expect(state.filter.tags?.out).toEqual(["fantasy"]);

		type("tag:fan");
		const suggestion = view.container.querySelector<HTMLButtonElement>('[role="option"]');
		expect(suggestion?.textContent).toContain("fantasy");
		await click(suggestion as HTMLButtonElement);
		expect(state.filter.tags?.in).toEqual(["fantasy"]);
		expect(state.text).toBe("");
	});

	it("Backspace on an empty box removes the last chip", async () => {
		view = await render(
			<Harness initial={{ tags: { in: ["fantasy"], out: [] }, words: { max: 50_000 } }} />,
		);
		press("Backspace");
		expect(state.filter).toEqual({ tags: { in: ["fantasy"], out: [] } });
		press("Backspace");
		expect(state.filter).toEqual({});
	});

	it("Esc with suggestions open closes them and keeps the typed text", async () => {
		view = await render(<Harness />);
		type("tag:fan");
		expect(view.container.querySelector('[role="option"]')).not.toBeNull();
		// Without preventDefault, a type=search input clears itself on Esc in Chromium.
		expect(press("Escape").defaultPrevented).toBe(true);
		expect(view.container.querySelector('[role="option"]')).toBeNull();
		expect(state.text).toBe("tag:fan");
	});

	it("leaves an unknown value as text", async () => {
		view = await render(<Harness />);
		type("tag:nope ");
		expect(state.filter).toEqual({});
		expect(state.text).toBe("tag:nope ");
	});

	it("LESE-9.1: offers Search everywhere first for typed text, and the shelf still filters on it", async () => {
		const everywhere = vi.fn();
		view = await render(<Harness onSearchEverywhere={everywhere} />);
		expect(view.container.querySelector('[role="option"]')).toBeNull();
		type("tag:fan");
		const rows = [...view.container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
		expect(rows[0]?.textContent).toBe('Search everywhere for "tag:fan"');
		expect(rows[1]?.textContent).toContain("fantasy");
		type("dune");
		expect(state.text).toBe("dune");
		press("ArrowDown");
		press("Enter");
		expect(everywhere).toHaveBeenCalledWith("dune");
		expect(state.filter).toEqual({});
	});

	it("LESE-9.1: Enter without picking a row keeps committing to the shelf filter", async () => {
		const everywhere = vi.fn();
		view = await render(<Harness onSearchEverywhere={everywhere} />);
		type("status:finished");
		press("Enter");
		expect(everywhere).not.toHaveBeenCalled();
		expect(state.filter).toEqual({ status: { in: ["finished"], out: [] } });
	});

	it("LESE-9.1: Esc with only the Search everywhere row still closes the search box at once", async () => {
		const closeSearch = vi.fn();
		view = await render(<Harness onSearchEverywhere={vi.fn()} onEscape={closeSearch} />);
		type("dune");
		press("Escape");
		expect(closeSearch).toHaveBeenCalledOnce();
	});
});
