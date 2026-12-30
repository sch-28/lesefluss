import { DEFAULT_PAGE_OPTIONS, type PageRotation } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { type Rendered, render } from "@/test/render";
import type { PageRenderer } from "../../pages/page-renderer";

vi.mock("@/utils/open-link", () => ({ openLink: vi.fn() }));
const { useShownPages } = await import("../use-shown-pages");

const file: PageRenderer = {
	pageCount: 4,
	size: () => ({ width: 100, height: 200 }),
	measure: async () => ({ width: 100, height: 200 }),
	draw: () => new Promise(() => {}),
	close: async () => {},
};
const bookTurned = (rotation: PageRotation, cropMargins?: boolean) =>
	({
		id: "scan",
		pageOptions: JSON.stringify({ ...DEFAULT_PAGE_OPTIONS, rotation, cropMargins }),
	}) as Book;

let shown: ReturnType<typeof useShownPages<PageRenderer>> | undefined;
function Harness(props: {
	book: Book;
	jumpTo: ((page: number) => void) | null;
	onPages: (renderer: PageRenderer | null) => void;
}) {
	shown = useShownPages(file, props.book, props.jumpTo, props.onPages);
	return null;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("the pages a book shows", () => {
	it("turn with the book's rotation, stay one object until it changes, and report each", async () => {
		const onPages = vi.fn();
		const jumpTo = vi.fn();
		view = await render(<Harness book={bookTurned(90)} jumpTo={jumpTo} onPages={onPages} />);
		const first = shown?.renderer;
		expect(shown?.rotation).toBe(90);
		expect(first?.size(0)).toEqual({ width: 200, height: 100 });
		await view.rerender(<Harness book={bookTurned(90)} jumpTo={jumpTo} onPages={onPages} />);
		expect(shown?.renderer).toBe(first);
		await view.rerender(<Harness book={bookTurned(0)} jumpTo={jumpTo} onPages={onPages} />);
		expect(shown?.renderer).toBe(file);
		expect(onPages.mock.calls.map(([r]) => r)).toEqual([first, null, file]);
		view.unmount();
		view = undefined;
		expect(onPages).toHaveBeenLastCalledWith(null);
	});

	it("are trimmed under the turn while Crop margins is on, the file itself again once off (LESE-284)", async () => {
		const onPages = vi.fn();
		view = await render(<Harness book={bookTurned(90, true)} jumpTo={null} onPages={onPages} />);
		const trimmed = shown?.renderer;
		expect(trimmed?.cropOf).toBeTypeOf("function");
		expect(trimmed?.size(0), "unknown until the page's border is found").toBeNull();
		await view.rerender(<Harness book={bookTurned(90, true)} jumpTo={null} onPages={onPages} />);
		expect(shown?.renderer).toBe(trimmed);
		await view.rerender(<Harness book={bookTurned(0, false)} jumpTo={null} onPages={onPages} />);
		expect(shown?.renderer).toBe(file);
		expect(onPages.mock.calls.map(([r]) => r)).toEqual([trimmed, null, file]);
	});

	it("follow a link into the book through the view's jump, and none without a view", async () => {
		const jumpTo = vi.fn();
		view = await render(<Harness book={bookTurned(0)} jumpTo={jumpTo} onPages={vi.fn()} />);
		shown?.onLink?.({ kind: "page", page: 2 });
		expect(jumpTo).toHaveBeenCalledExactlyOnceWith(2);
		await view.rerender(<Harness book={bookTurned(0)} jumpTo={null} onPages={vi.fn()} />);
		expect(shown?.onLink).toBeUndefined();
	});
});
