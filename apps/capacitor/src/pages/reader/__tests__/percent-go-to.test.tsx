import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import { PercentGoTo, parsePercent } from "../percent-go-to";

describe("parsePercent", () => {
	it("is the word that far into the book", () => {
		expect(parsePercent("50", 1000)).toEqual({ word: 500 });
		expect(parsePercent("42,5 %", 1000)).toEqual({ word: 425 });
		expect(parsePercent("0", 1000)).toEqual({ word: 0 });
	});

	it("goes to the last word at 100, never past it", () => {
		expect(parsePercent("100", 1000)).toEqual({ word: 999 });
	});

	it("refuses what is not a percent", () => {
		for (const typed of ["101", "-5", "abc", "1e2", "5.", "Infinity"]) {
			expect(parsePercent(typed, 1000), typed).toEqual({ error: "Type a percent from 0 to 100" });
		}
	});

	it("is nothing while empty, and the first word in an empty book", () => {
		expect(parsePercent("  ", 1000)).toBeNull();
		expect(parsePercent("30", 0)).toEqual({ word: 0 });
	});
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

function type(input: HTMLInputElement, value: string) {
	act(() => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

function submit(form: HTMLFormElement) {
	act(() => {
		form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	});
}

describe("PercentGoTo", () => {
	async function mount() {
		const onGoTo = vi.fn();
		view = await render(<PercentGoTo wordCount={200} onGoTo={onGoTo} />);
		const input = view.container.querySelector<HTMLInputElement>(
			'input[aria-label="Go to percent"]',
		);
		const form = view.container.querySelector("form");
		if (!input || !form) throw new Error("no field");
		return { onGoTo, input, form };
	}

	it("jumps to the typed percent and empties the field", async () => {
		const { onGoTo, input, form } = await mount();
		expect(view?.getButton("Go").disabled).toBe(true);
		type(input, "25");
		expect(view?.getButton("Go").disabled).toBe(false);
		submit(form);
		expect(onGoTo).toHaveBeenCalledWith(50);
		expect(input.value).toBe("");
	});

	it("marks a bad percent while it is typed, keeps Go off and goes nowhere", async () => {
		const { onGoTo, input, form } = await mount();
		type(input, "150");
		expect(view?.container.querySelector('[role="alert"]')?.textContent).toBe(
			"Type a percent from 0 to 100",
		);
		expect(input.getAttribute("aria-invalid")).toBe("true");
		expect(view?.getButton("Go").disabled).toBe(true);
		submit(form);
		expect(onGoTo).not.toHaveBeenCalled();
		type(input, "15");
		expect(view?.container.querySelector('[role="alert"]')).toBeNull();
		expect(view?.getButton("Go").disabled).toBe(false);
	});
});

describe("Go to percent in both readers", () => {
	// Neither reader page has a render harness; this keeps the wiring from being dropped.
	it.each([
		["the classic reader", "../index.tsx", "onGoTo: navigateToWord"],
		["the new reader", "../../../reader/shell/reader-sheets.tsx", "onGoTo: goToWord"],
	])("%s passes the percent jump as a browse jump", (_name, file, jump) => {
		const source = readFileSync(resolve(__dirname, file), "utf8");
		expect(source).toContain("goToPercent={{ wordCount: ");
		expect(source).toContain(jump);
	});
});
