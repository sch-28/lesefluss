import { afterEach, describe, expect, it } from "vitest";
import { pageKeyMove } from "../use-page-keys";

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

	it("stay off while a sheet or menu is open", () => {
		const dialog = document.createElement("div");
		dialog.setAttribute("role", "dialog");
		dialog.setAttribute("data-state", "open");
		document.body.append(dialog);
		expect(pageKeyMove(key("ArrowRight"))).toBeNull();
	});
});
