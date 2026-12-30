import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "../../../test/render";
import { type PageKeyMove, pageKeyMove } from "../page-key-move";
import { usePageKeys } from "../use-page-keys";

const key = (k: string, init: KeyboardEventInit = {}, target: Element = document.body) => {
	const event = new KeyboardEvent("keyup", { key: k, bubbles: true, ...init });
	Object.defineProperty(event, "target", { value: target });
	return event;
};

afterEach(() => {
	document.body.innerHTML = "";
});

describe("the page keys", () => {
	it("turn with the arrows, Space and the page keys, and jump with Home and End", () => {
		expect(pageKeyMove(key("ArrowRight"))).toEqual({ by: 1 });
		expect(pageKeyMove(key("ArrowLeft"))).toEqual({ by: -1 });
		expect(pageKeyMove(key(" "))).toEqual({ by: 1 });
		expect(pageKeyMove(key(" ", { shiftKey: true }))).toEqual({ by: -1 });
		expect(pageKeyMove(key("PageDown"))).toEqual({ by: 1 });
		expect(pageKeyMove(key("PageUp"))).toEqual({ by: -1 });
		expect(pageKeyMove(key("Home"))).toEqual({ to: "first" });
		expect(pageKeyMove(key("End"))).toEqual({ to: "last" });
	});

	it("right to left, the arrows point the way the pages go and Space and Page Down stay forward", () => {
		expect(pageKeyMove(key("ArrowLeft"), "rtl")).toEqual({ by: 1 });
		expect(pageKeyMove(key("ArrowRight"), "rtl")).toEqual({ by: -1 });
		expect(pageKeyMove(key(" "), "rtl")).toEqual({ by: 1 });
		expect(pageKeyMove(key(" ", { shiftKey: true }), "rtl")).toEqual({ by: -1 });
		expect(pageKeyMove(key("PageDown"), "rtl")).toEqual({ by: 1 });
		expect(pageKeyMove(key("PageUp"), "rtl")).toEqual({ by: -1 });
		expect(pageKeyMove(key("Home"), "rtl")).toEqual({ to: "first" });
		expect(pageKeyMove(key("End"), "rtl")).toEqual({ to: "last" });
	});

	it("leave keys with a modifier and keys typed into a field alone", () => {
		expect(pageKeyMove(key("ArrowRight", { ctrlKey: true }))).toBeNull();
		expect(pageKeyMove(key("ArrowRight", { shiftKey: true }))).toBeNull();
		const input = document.createElement("input");
		document.body.append(input);
		expect(pageKeyMove(key("ArrowRight", {}, input))).toBeNull();
		const slider = document.createElement("div");
		slider.setAttribute("role", "slider");
		document.body.append(slider);
		expect(pageKeyMove(key("End", {}, slider))).toBeNull();
	});

	it("take the keys of a slider a tap focused, not of one focused otherwise", () => {
		const slider = document.createElement("div");
		slider.setAttribute("role", "slider");
		slider.tabIndex = 0;
		document.body.append(slider);
		slider.focus();
		expect(pageKeyMove(key("ArrowRight", {}, slider))).toBeNull();
		slider.blur();
		slider.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		slider.focus();
		expect(pageKeyMove(key("ArrowRight", {}, slider))).toEqual({ by: 1 });
	});

	it("stay off while a sheet or menu is open", () => {
		const dialog = document.createElement("div");
		dialog.setAttribute("role", "dialog");
		dialog.setAttribute("data-state", "open");
		document.body.append(dialog);
		expect(pageKeyMove(key("ArrowRight"))).toBeNull();
	});
});

function Keys({ on, onMove }: { on: boolean; onMove: (move: PageKeyMove) => void }) {
	usePageKeys(on, onMove);
	return null;
}

const press = (type: "keydown" | "keyup", k: string) =>
	window.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true }));

describe("the page keys hook", () => {
	it("turns on a key that went down and came up while on", async () => {
		const onMove = vi.fn();
		await render(createElement(Keys, { on: true, onMove }));
		press("keydown", " ");
		press("keyup", " ");
		expect(onMove.mock.calls).toEqual([[{ by: 1 }]]);
	});

	it("LESE-413.11 ac-2: a key that went down while off (Space at drawing's Done) turns nothing as it comes up", async () => {
		const onMove = vi.fn();
		const view = await render(createElement(Keys, { on: false, onMove }));
		press("keydown", " ");
		await view.rerender(createElement(Keys, { on: true, onMove }));
		press("keyup", " ");
		expect(onMove).not.toHaveBeenCalled();
		press("keydown", " ");
		press("keyup", " ");
		expect(onMove.mock.calls).toEqual([[{ by: 1 }]]);
	});
});
