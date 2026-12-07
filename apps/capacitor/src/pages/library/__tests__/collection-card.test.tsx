import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { type Rendered, render } from "../../../test/render";
import CollectionCard from "../collection-card";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const books = [makeBook({ id: "a", title: "Mort" }), makeBook({ id: "b", title: "Sourcery" })];

describe("CollectionCard", () => {
	it.each([
		"grid",
		"list",
	] as const)("names the collection and its read count on the %s surface", async (surface) => {
		view = await render(
			<CollectionCard
				name="Discworld"
				books={books}
				finished={1}
				covers={new Map()}
				surface={surface}
				onOpen={() => {}}
				onMenu={() => {}}
			/>,
		);
		const card = view.container.querySelector("[data-testid=library-collection-card]");
		expect(card?.getAttribute("aria-label")).toBe("Discworld, collection");
		const details = document.getElementById(card?.getAttribute("aria-describedby") ?? "");
		// The grid's cover badge carries the count, so its line leaves it out.
		expect(details?.textContent).toBe(surface === "grid" ? "1 / 2 read" : "2 books · 1 / 2 read");
	});

	it("says whose list a friend's shared copy is", async () => {
		view = await render(
			<CollectionCard
				name="Discworld"
				owner="from Anna"
				books={books}
				finished={1}
				covers={new Map()}
				surface="grid"
				onOpen={() => {}}
				onMenu={() => {}}
			/>,
		);
		const card = view.container.querySelector("[data-testid=library-collection-card]");
		const details = document.getElementById(card?.getAttribute("aria-describedby") ?? "");
		expect(details?.textContent).toBe("1 / 2 read · from Anna");
	});

	it("opens the menu from its more button without opening the collection", async () => {
		const onOpen = vi.fn();
		const onMenu = vi.fn();
		view = await render(
			<CollectionCard
				name="Discworld"
				books={books}
				finished={0}
				covers={new Map()}
				surface="grid"
				onOpen={onOpen}
				onMenu={onMenu}
			/>,
		);
		const more = [...view.container.querySelectorAll("button")].find(
			(b) => b.dataset.testid !== "library-collection-card",
		);
		more?.click();
		expect(onMenu).toHaveBeenCalledTimes(1);
		expect(onOpen).not.toHaveBeenCalled();
	});

	it("shows the collection's picture alone instead of stacked covers", async () => {
		view = await render(
			<CollectionCard
				name="Discworld"
				books={books}
				finished={0}
				covers={new Map([["a", "data:image/png;base64,A"]])}
				picture="data:image/webp;base64,P"
				surface="grid"
				onOpen={() => {}}
				onMenu={() => {}}
			/>,
		);
		const srcs = [...view.container.querySelectorAll("img")].map((i) => i.getAttribute("src"));
		expect(srcs).toEqual(["data:image/webp;base64,P"]);
	});
});
