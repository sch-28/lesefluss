import { act, useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@/test/render";
import { createPageZoom, type PageZoomStore } from "../page-zoom-store";
import { pageZoomLevelOf, setPageZoomLevel, useRememberedZoom } from "../remembered-zoom";

beforeEach(() => {
	vi.useFakeTimers();
	localStorage.clear();
});
afterEach(() => vi.useRealTimers());

const storeOf = (bookId: string) =>
	createPageZoom(pageZoomLevelOf(bookId), (level) => setPageZoomLevel(bookId, level));

/** Stands in for the page view, which keeps what it shows. */
function Page({ store }: { store: PageZoomStore }) {
	useRememberedZoom(store);
	return null;
}

/** Stands in for the strip, which opens and closes at fit, as useLaidZoom does with opensAtFit. */
function Strip({ store }: { store: PageZoomStore }) {
	useLayoutEffect(() => {
		store.reset();
		return () => store.reset();
	}, [store]);
	return null;
}

const Shell = ({ store, isScroll }: { store: PageZoomStore; isScroll: boolean }) =>
	isScroll ? <Strip store={store} /> : <Page store={store} />;

describe("the page view's remembered zoom", () => {
	it("reads back what was stored, clamped, and fit for nothing, blank or garbage", () => {
		expect(pageZoomLevelOf("b1")).toBe(1);
		setPageZoomLevel("b1", 2.5);
		expect(pageZoomLevelOf("b1")).toBe(2.5);
		expect(pageZoomLevelOf("b2"), "per book").toBe(1);
		setPageZoomLevel("b1", 1);
		expect(localStorage.getItem("lesefluss:page-zoom:b1")).toBeNull();
		for (const [stored, level] of [
			["99", 5],
			["nope", 1],
			["", 1],
			[" ", 1],
		] as const) {
			localStorage.setItem("lesefluss:page-zoom:b1", stored);
			expect(pageZoomLevelOf("b1"), JSON.stringify(stored)).toBe(level);
		}
	});

	it("without storage the book opens at fit and a save throws nothing", () => {
		const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("denied");
		});
		const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("denied");
		});
		expect(pageZoomLevelOf("b1")).toBe(1);
		expect(() => setPageZoomLevel("b1", 2)).not.toThrow();
		get.mockRestore();
		set.mockRestore();
	});

	it("opens the store at the stored level, so the page lays out once at it", () => {
		setPageZoomLevel("b1", 2);
		const store = storeOf("b1");
		expect(store.get().zoom).toBe(2);
		expect(store.opening()).toBe(2);
	});

	it("saves a settled level and hands it to the next opening", async () => {
		const store = storeOf("b1");
		await render(<Shell store={store} isScroll={false} />);
		act(() => store.zoomTo(1.5));
		act(() => store.zoomTo(2));
		expect(pageZoomLevelOf("b1")).toBe(1);
		expect(store.opening()).toBe(2);
		act(() => vi.advanceTimersByTime(300));
		expect(pageZoomLevelOf("b1")).toBe(2);
	});

	it("a close before the save lands still saves", async () => {
		const store = storeOf("b1");
		const view = await render(<Shell store={store} isScroll={false} />);
		act(() => store.zoomTo(3));
		view.unmount();
		expect(pageZoomLevelOf("b1")).toBe(3);
	});

	it("a switch to the strip keeps the level, though the strip resets to fit", async () => {
		const store = storeOf("b1");
		const view = await render(<Shell store={store} isScroll={false} />);
		act(() => store.zoomTo(2));
		act(() => vi.advanceTimersByTime(300));
		await view.rerender(<Shell store={store} isScroll />);
		act(() => vi.advanceTimersByTime(300));
		expect(store.get().zoom).toBe(1);
		expect(pageZoomLevelOf("b1")).toBe(2);
		expect(store.opening()).toBe(2);
	});

	it("a strip zoomed away from fit, switched to pages, never forgets the level", async () => {
		setPageZoomLevel("b1", 2);
		const store = storeOf("b1");
		const view = await render(<Shell store={store} isScroll />);
		act(() => store.zoomTo(3));
		await view.rerender(<Shell store={store} isScroll={false} />);
		act(() => vi.advanceTimersByTime(300));
		expect(pageZoomLevelOf("b1")).toBe(2);
		expect(store.opening()).toBe(2);
	});
});
