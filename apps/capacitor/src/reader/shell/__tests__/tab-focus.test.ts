import { afterEach, describe, expect, it } from "vitest";
import { markTabFocus } from "../tab-focus";

let stop: (() => void) | undefined;
afterEach(() => {
	stop?.();
	stop = undefined;
	document.body.innerHTML = "";
});

function surface() {
	const before = document.body.appendChild(document.createElement("button"));
	const view = document.body.appendChild(document.createElement("div"));
	view.tabIndex = 0;
	stop = markTabFocus(view);
	return { before, view };
}

const key = (k: string) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k }));
const marked = (el: HTMLElement) => el.hasAttribute("data-tab-focus");

describe("reading surface focus ring", () => {
	it("shows when Tab brings the focus to the book", () => {
		const { before, view } = surface();
		before.focus();
		key("Tab");
		view.focus();
		expect(marked(view)).toBe(true);
	});

	it("stays off for a pointer re-focus followed by a page-turn key", () => {
		const { before, view } = surface();
		before.focus();
		document.dispatchEvent(new Event("pointerdown"));
		view.focus();
		key("PageDown");
		key(" ");
		key("ArrowRight");
		expect(marked(view)).toBe(false);
	});

	it("stays off for the reader's own focus on open", () => {
		const { view } = surface();
		key("Enter");
		view.focus();
		expect(marked(view)).toBe(false);
	});

	it("goes away on a tap and when the focus leaves", () => {
		const { before, view } = surface();
		before.focus();
		key("Tab");
		view.focus();
		document.dispatchEvent(new Event("pointerdown"));
		expect(marked(view)).toBe(false);

		before.focus();
		key("Tab");
		view.focus();
		before.focus();
		expect(marked(view)).toBe(false);
	});

	it("stays off when a Tab landed elsewhere and the reader focuses the book later", () => {
		const { before, view } = surface();
		key("Tab");
		before.focus();
		view.focus();
		expect(marked(view)).toBe(false);
	});

	it("is gone and stays off once the reader stops", () => {
		const { before, view } = surface();
		before.focus();
		key("Tab");
		view.focus();
		stop?.();
		stop = undefined;
		expect(marked(view)).toBe(false);

		before.focus();
		key("Tab");
		view.focus();
		expect(marked(view)).toBe(false);
	});
});
