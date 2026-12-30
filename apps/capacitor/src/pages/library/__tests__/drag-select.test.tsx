import { act, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tabBarHidden } from "../../../components/app-shell/tab-bar-visibility";
import { click, type Rendered, render } from "../../../test/render";
import BulkActionBar from "../bulk-action-bar";
import { useDragSelect } from "../use-drag-select";
import type { UseLibrarySelection } from "../use-library-selection";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

function Grid(props: { isActive: boolean; onOver: (id: string) => void; onEnd: () => void }) {
	const ref = useRef<HTMLDivElement>(null);
	useDragSelect(ref, props);
	return (
		<div ref={ref} data-testid="grid">
			<div data-book-id="b1">one</div>
		</div>
	);
}

function move(target: EventTarget | null | undefined = book()): TouchEvent {
	const e = new TouchEvent("touchmove", { bubbles: true, cancelable: true });
	Object.defineProperty(e, "touches", { value: [{ clientX: 1, clientY: 1 }] });
	act(() => {
		target?.dispatchEvent(e);
	});
	return e;
}

const book = () => view?.container.querySelector("[data-book-id]") ?? null;

describe("useDragSelect", () => {
	it("holds the page still and follows the finger only while a drag runs", async () => {
		const onOver = vi.fn();
		const onEnd = vi.fn();
		vi.spyOn(document, "elementFromPoint").mockImplementation(() => book());
		view = await render(<Grid isActive={false} onOver={onOver} onEnd={onEnd} />);
		expect(move().defaultPrevented).toBe(false);
		expect(onOver).not.toHaveBeenCalled();

		await view.rerender(<Grid isActive onOver={onOver} onEnd={onEnd} />);
		const grid = view.container.querySelector<HTMLElement>("[data-testid=grid]");
		expect(grid?.style.touchAction).toBe("none");
		expect(move().defaultPrevented).toBe(true);
		expect(onOver).toHaveBeenCalledWith("b1");
		act(() => {
			window.dispatchEvent(new TouchEvent("touchend"));
		});
		expect(onEnd).toHaveBeenCalledOnce();

		await view.rerender(<Grid isActive={false} onOver={onOver} onEnd={onEnd} />);
		expect(grid?.style.touchAction).toBe("");
		expect(move().defaultPrevented).toBe(false);
		vi.restoreAllMocks();
	});

	// A window-wide non-passive touchmove listener holds every swipe on the page for the main thread (LESE-421.2).
	it("listens on the grid only, never window-wide, and stops listening on unmount", async () => {
		const onWindow = vi.spyOn(window, "addEventListener");
		const onOver = vi.fn();
		vi.spyOn(document, "elementFromPoint").mockImplementation(() => book());
		view = await render(<Grid isActive onOver={onOver} onEnd={vi.fn()} />);
		expect(onWindow.mock.calls.map(([type]) => type)).not.toContain("touchmove");
		expect(move(window).defaultPrevented, "a move outside the grid scrolls").toBe(false);
		expect(move().defaultPrevented).toBe(true);
		const grid = view.container.querySelector<HTMLElement>("[data-testid=grid]");
		view.unmount();
		view = undefined;
		const e = new TouchEvent("touchmove", { bubbles: true, cancelable: true });
		Object.defineProperty(e, "touches", { value: [{ clientX: 1, clientY: 1 }] });
		grid?.dispatchEvent(e);
		expect(e.defaultPrevented, "no listener is left on the unmounted grid").toBe(false);
		vi.restoreAllMocks();
	});
});

describe("BulkActionBar", () => {
	it("takes the tab bar's place while it is shown", async () => {
		const selection = {
			isRunning: false,
			picked: [],
			pickedSeries: [],
			pickedCount: 0,
			progress: { done: 0, total: 0 },
			exit: vi.fn(),
			allVisibleSelected: false,
			visibleCount: 0,
			toggleAllVisible: vi.fn(),
			openSheet: vi.fn(),
		} as unknown as UseLibrarySelection;
		expect(tabBarHidden.get()).toBe(false);
		view = await render(<BulkActionBar selection={selection} />);
		expect(tabBarHidden.get()).toBe(true);
		view.unmount();
		view = undefined;
		expect(tabBarHidden.get()).toBe(false);
	});

	it("names each bulk action on the bar, with Delete apart and the rare ones under More", async () => {
		const selection = {
			isRunning: false,
			picked: [{ id: "a" }],
			pickedSeries: [],
			pickedCount: 1,
			progress: { done: 0, total: 0 },
			exit: vi.fn(),
			allVisibleSelected: false,
			visibleCount: 1,
			toggleAllVisible: vi.fn(),
			openSheet: vi.fn(),
			setDeleteOpen: vi.fn(),
		} as unknown as UseLibrarySelection;
		view = await render(<BulkActionBar selection={selection} />);
		await click(view.getButton("Status"));
		expect(selection.openSheet).toHaveBeenCalledWith("status");
		await click(view.getButton("Collection"));
		expect(selection.openSheet).toHaveBeenCalledWith("collection");
		await click(view.getButton("Series"));
		expect(selection.openSheet).toHaveBeenCalledWith("series");
		await click(view.getButton("Delete"));
		expect(selection.setDeleteOpen).toHaveBeenCalledWith(true);
		await click(view.getButton("More bulk actions"));
		expect(selection.openSheet).toHaveBeenCalledWith("actions");
		const actions = [...view.container.querySelectorAll("[role=toolbar] button")].map(
			(b) => b.getAttribute("aria-label") ?? b.textContent?.trim(),
		);
		expect(actions.slice(-2), "Delete stands apart, last").toEqual(["More bulk actions", "Delete"]);
	});
});
