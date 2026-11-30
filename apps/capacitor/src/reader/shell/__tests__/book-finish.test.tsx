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

const { readsEnd, useBookFinish, useFinishOnLastPage, useFinishOnReadEnd } = await import(
	"../book-finish"
);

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
}: {
	controller: PositionController;
	pageCount: number;
}) {
	finish = useBookFinish("b1", null);
	useFinishOnLastPage(finish, controller, wholePages(pageCount));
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

	it("a finished book read again stays finished and is not finished twice", async () => {
		const { controller, move } = fakeController();
		rendered = await render(<TextBook controller={controller} finishedAt={5} />);
		shownLast = WORDS - 1;
		await move(10, "settle");
		await move(WORDS - 1, "settle");
		expect(db.markBookFinished).not.toHaveBeenCalled();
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

	it("a page book finishes on its last page, a one-page book on open", async () => {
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
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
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
