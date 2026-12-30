import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "@/test/render";
import type { SaveSource } from "@/test-hooks/reader";
import type { PositionController } from "../../position/types";
import { wholePages } from "../layout-views/page-positions";
import type { LayoutView } from "../use-layout-view";

const db = vi.hoisted(() => ({
	markBookFinished: vi.fn(async () => true),
	markBookNotFinished: vi.fn(async () => {}),
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@/pages/reader/position-write", () => ({ requestSyncPush: vi.fn() }));
vi.mock("@/components/toast", () => ({ toast: { error: vi.fn() } }));

const { useBookFinish } = await import("../book-finish");
const { readsEnd, useFinishOnLastPage, useFinishOnReadEnd } = await import("../finish-on-end");

type Listener = (word: number, source: SaveSource) => void;
function fakeController() {
	const listeners = new Set<Listener>();
	let anchor: number | null = null;
	const controller = {
		subscribe: (listener: Listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		browseAnchor: () => anchor,
	} as unknown as PositionController;
	return {
		controller,
		browse: (isBrowsing: boolean) => {
			anchor = isBrowsing ? 0 : null;
		},
		move: (word: number, source: SaveSource) =>
			act(async () => {
				for (const listener of listeners) listener(word, source);
			}),
	};
}

const WORDS = 1000;
let shownLast = 0;
const view = {
	api: { visibleWords: () => ({ first: 0, last: shownLast }) },
} as never as LayoutView;
let finish: ReturnType<typeof useBookFinish> | undefined;

function TextBook({
	controller,
	finishedAt = null,
}: {
	controller: PositionController;
	finishedAt?: number | null;
}) {
	finish = useBookFinish("b1", finishedAt);
	useFinishOnReadEnd(finish, controller, view, WORDS);
	return <p>{finish.isFinished ? "finished" : "open"}</p>;
}
function PageBook({
	controller,
	pageCount,
	shownAs = "strip",
}: {
	controller: PositionController;
	pageCount: number;
	shownAs?: "strip" | "pages";
}) {
	finish = useBookFinish("b1", null);
	useFinishOnLastPage(finish, controller, wholePages(pageCount), shownAs);
	return <p>{finish.isFinished ? "finished" : "open"}</p>;
}

let rendered: Rendered | undefined;
beforeEach(() => {
	db.markBookFinished.mockClear();
	db.markBookNotFinished.mockClear();
	shownLast = 0;
});
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
});

describe("reading the end (LESE-327)", () => {
	it("only the user reading on reads the end: never a browse, a jump or a restored place", () => {
		expect(readsEnd("settle", false, true)).toBe(true);
		expect(readsEnd("rsvp", false, true)).toBe(true);
		expect(readsEnd("read-aloud", false, true)).toBe(true);
		expect(readsEnd("settle", true, true)).toBe(false);
		expect(readsEnd("settle", false, false)).toBe(false);
		for (const source of ["browse", "jump", "scrub", "kept-local", "adopted"] as SaveSource[])
			expect(readsEnd(source, false, true)).toBe(false);
	});

	it("a settle with the last words on screen finishes the book once; 96% does not", async () => {
		const { controller, move } = fakeController();
		rendered = await render(<TextBook controller={controller} />);
		shownLast = 960;
		await move(900, "settle");
		expect(db.markBookFinished).not.toHaveBeenCalled();
		shownLast = WORDS - 1;
		await move(980, "settle");
		await move(985, "settle");
		await flush();
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
		expect(rendered.text()).toBe("finished");
	});

	it("RSVP on the last word finishes; a fling to the end does not", async () => {
		const { controller, move, browse } = fakeController();
		rendered = await render(<TextBook controller={controller} />);
		shownLast = WORDS - 1;
		await move(WORDS - 1, "browse");
		browse(true);
		await move(WORDS - 1, "settle");
		expect(db.markBookFinished).not.toHaveBeenCalled();
		browse(false);
		await move(WORDS - 1, "rsvp");
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
	});

	it("a finished book read again to its end stays finished and is marked once, which lifts a stored Reading (LESE-331)", async () => {
		const { controller, move } = fakeController();
		rendered = await render(<TextBook controller={controller} finishedAt={5} />);
		shownLast = 500;
		await move(10, "settle");
		expect(db.markBookFinished).not.toHaveBeenCalled();
		shownLast = WORDS - 1;
		await move(WORDS - 1, "settle");
		await move(WORDS - 1, "settle");
		await flush();
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
		expect(rendered.text()).toBe("finished");
	});

	it("a finish or its undo arriving by sync shows during the visit (LESE-331)", async () => {
		const { controller } = fakeController();
		rendered = await render(<TextBook controller={controller} />);
		expect(rendered.text()).toBe("open");
		await rendered.rerender(<TextBook controller={controller} finishedAt={7} />);
		expect(rendered.text()).toBe("finished");
		await rendered.rerender(<TextBook controller={controller} finishedAt={null} />);
		expect(rendered.text()).toBe("open");
		expect(db.markBookFinished).not.toHaveBeenCalled();
	});

	it("a pull landing under this visit's own write does not undo it (LESE-331)", async () => {
		let land: () => void = () => {};
		db.markBookFinished.mockImplementationOnce(
			() => new Promise<boolean>((resolve) => (land = () => resolve(true))),
		);
		const { controller } = fakeController();
		rendered = await render(<TextBook controller={controller} finishedAt={null} />);
		await act(async () => finish?.set(true));
		await rendered.rerender(<TextBook controller={controller} finishedAt={3} />);
		await rendered.rerender(<TextBook controller={controller} finishedAt={null} />);
		expect(rendered.text()).toBe("finished");
		await act(async () => land());
		await flush();
		expect(rendered.text()).toBe("finished");
	});

	it("Mark as not finished holds for the visit: reading the end again does not undo it", async () => {
		const { controller, move } = fakeController();
		rendered = await render(<TextBook controller={controller} finishedAt={5} />);
		await act(async () => finish?.set(false));
		expect(db.markBookNotFinished).toHaveBeenCalledTimes(1);
		shownLast = WORDS - 1;
		await move(WORDS - 1, "settle");
		expect(db.markBookFinished).not.toHaveBeenCalled();
		expect(rendered.text()).toBe("open");
		await act(async () => finish?.set(true));
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
	});

	it("a page book in the strip finishes on its last page; a one-page book only by Mark as finished (LESE-414.1)", async () => {
		const { controller, move } = fakeController();
		rendered = await render(<PageBook controller={controller} pageCount={3} />);
		await move(1000, "settle");
		expect(db.markBookFinished).not.toHaveBeenCalled();
		await move(2000, "browse");
		expect(db.markBookFinished).not.toHaveBeenCalled();
		await move(2000, "settle");
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
		rendered.unmount();

		db.markBookFinished.mockClear();
		const single = fakeController();
		rendered = await render(<PageBook controller={single.controller} pageCount={1} />);
		await flush();
		await single.move(0, "settle");
		await single.move(0, "settle");
		await flush();
		expect(db.markBookFinished).not.toHaveBeenCalled();
		expect(rendered.text()).toBe("open");
		await act(async () => finish?.set(true));
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
	});

	it("turning to the last page in Page view finishes nothing, a one-page book neither; Mark as finished does (LESE-339)", async () => {
		const { controller, move } = fakeController();
		rendered = await render(<PageBook controller={controller} pageCount={3} shownAs="pages" />);
		await move(1000, "settle");
		await move(2000, "settle");
		await move(2000, "settle");
		await flush();
		expect(db.markBookFinished).not.toHaveBeenCalled();
		expect(rendered.text()).toBe("open");
		await act(async () => finish?.set(true));
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
		rendered.unmount();

		db.markBookFinished.mockClear();
		const single = fakeController();
		rendered = await render(
			<PageBook controller={single.controller} pageCount={1} shownAs="pages" />,
		);
		await flush();
		expect(db.markBookFinished).not.toHaveBeenCalled();
	});

	it("a failed write puts the state back", async () => {
		db.markBookFinished.mockRejectedValueOnce(new Error("disk"));
		const { controller } = fakeController();
		rendered = await render(<TextBook controller={controller} />);
		await act(async () => finish?.set(true));
		await flush();
		expect(rendered.text()).toBe("open");
	});
});
