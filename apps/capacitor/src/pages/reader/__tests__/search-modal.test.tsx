import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Highlight } from "@/services/db/schema";
import { click, flush, type Rendered, render } from "@/test/render";

const pointer = vi.hoisted(() => ({ isDesktop: false }));
vi.mock("@/hooks/use-media-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/hooks/use-media-query")>()),
	useDesktopOverlay: () => pointer.isDesktop,
}));
vi.mock("@lesefluss/ui/drawer", () => {
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return {
		Drawer: ({
			open,
			direction,
			children,
		}: {
			open: boolean;
			direction?: string;
			children?: React.ReactNode;
		}) =>
			open ? (
				<div data-testid="drawer" data-direction={direction ?? "bottom"}>
					{children}
				</div>
			) : null,
		DrawerContent: Pass,
		DrawerDescription: Pass,
		DrawerHeader: Pass,
		DrawerTitle: Pass,
	};
});

const { default: SearchModal } = await import("../search-modal");

const content = "A needle here. Then hay, and another Needle there.";
const note = {
	id: "h1",
	bookId: "b1",
	startWord: 40,
	startCharInWord: 0,
	endWord: 41,
	endCharInWord: 0,
	color: "yellow",
	text: "hay",
	note: "the needle note",
	createdAt: 1,
	updatedAt: 1,
} as Highlight;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	pointer.isDesktop = false;
});

async function open() {
	const calls = { onJump: vi.fn(), onJumpWord: vi.fn(), onClose: vi.fn() };
	view = await render(
		<SearchModal isOpen content={content} highlights={[note]} wordCount={100} {...calls} />,
	);
	return calls;
}

async function type(query: string) {
	const input = document.querySelector<HTMLInputElement>("input[aria-label='Search in book']");
	if (!input) throw new Error("no search field");
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, query);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await flush();
}

const rows = () => [...document.querySelectorAll<HTMLButtonElement>("[data-testid=search-result]")];

describe("the search inside a book", () => {
	it("opens on the text hits, each with its share of the book, and counts the notes beside them", async () => {
		await open();
		await type("needle");
		const chips = [...document.querySelectorAll("[data-slot=filter-chip]")].map(
			(c) => c.textContent,
		);
		expect(chips).toEqual(["All3", "Text2", "Highlights and notes1"]);
		expect(rows().map((r) => r.dataset.kind)).toEqual(["text", "text"]);
		expect(rows()[1]?.textContent).toContain("74%");
		expect(rows()[1]?.querySelector("mark")?.textContent).toBe("Needle");
	});

	it("hands a text hit's offset and the query to the hit bar, and a note's word to the reader's preview jump", async () => {
		const calls = await open();
		await type("needle");
		await click(rows()[1] as HTMLButtonElement);
		expect(calls.onJump).toHaveBeenCalledWith(content.indexOf("Needle"), "needle");
		expect(calls.onJumpWord).not.toHaveBeenCalled();
		expect(calls.onClose).toHaveBeenCalledTimes(1);

		await click(view?.getButton(/^All/) as HTMLButtonElement);
		const highlight = rows().find((r) => r.dataset.kind === "highlight");
		await click(highlight as HTMLButtonElement);
		expect(calls.onJumpWord).toHaveBeenCalledWith(40);
		expect(calls.onJump).toHaveBeenCalledTimes(1);
	});

	it("reaches every hit of a common word: more rows, and the next one from the place on screen (LESE-432.10)", async () => {
		const calls = { onJump: vi.fn(), onJumpWord: vi.fn(), onClose: vi.fn() };
		const long = Array.from({ length: 250 }, (_, i) => `needle ${i} hay.`).join(" ");
		const at = long.indexOf("180 hay");
		view = await render(
			<SearchModal
				isOpen
				content={long}
				fromChar={at}
				highlights={[]}
				wordCount={750}
				{...calls}
			/>,
		);
		await type("needle");
		const chips = [...document.querySelectorAll("[data-slot=filter-chip]")];
		expect(
			chips.map((c) => c.textContent),
			"All would repeat the only kind",
		).toEqual(["Text250"]);
		expect(rows()).toHaveLength(100);
		await click(view?.getButton("Show more hits") as HTMLButtonElement);
		await click(view?.getButton("Show more hits") as HTMLButtonElement);
		expect(rows()).toHaveLength(250);
		expect(view?.queryButton("Show more hits")).toBeNull();
		await click(view?.getButton(/^Next hit from here/) as HTMLButtonElement);
		expect(calls.onJump).toHaveBeenCalledWith(long.indexOf("needle 181"), "needle");
		expect(calls.onClose).toHaveBeenCalledTimes(1);
	});

	it("opens as a panel at the right with a mouse on a wide screen and from the bottom on touch", async () => {
		pointer.isDesktop = true;
		await open();
		expect(document.querySelector("[data-testid=drawer]")?.getAttribute("data-direction")).toBe(
			"right",
		);
		view?.unmount();
		pointer.isDesktop = false;
		await open();
		expect(document.querySelector("[data-testid=drawer]")?.getAttribute("data-direction")).toBe(
			"bottom",
		);
	});

	it("reopens on the text hits after another kind was picked", async () => {
		const calls = await open();
		await type("needle");
		await click(view?.getButton(/^Highlights and notes/) as HTMLButtonElement);
		const modal = (isOpen: boolean) => (
			<SearchModal
				isOpen={isOpen}
				content={content}
				highlights={[note]}
				wordCount={100}
				{...calls}
			/>
		);
		await view?.rerender(modal(false));
		await view?.rerender(modal(true));
		expect(view?.getButton(/^Text/).getAttribute("aria-pressed")).toBe("true");
		expect(rows().map((r) => r.dataset.kind)).toEqual(["text", "text"]);
	});

	it("closes without a jump", async () => {
		const calls = await open();
		await type("needle");
		await click(view?.getButton("Close") as HTMLButtonElement);
		expect(calls.onClose).toHaveBeenCalledTimes(1);
		expect(calls.onJump).not.toHaveBeenCalled();
		expect(calls.onJumpWord).not.toHaveBeenCalled();
	});
});
