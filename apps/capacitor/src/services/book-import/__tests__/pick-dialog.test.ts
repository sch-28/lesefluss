import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOCUS_CANCEL_GRACE_MS, openWebFilePicker } from "../sources/pick-dialog";

let input: HTMLInputElement;

function choose(names: string[]) {
	const files = names.map((name) => new File(["x"], name));
	Object.defineProperty(input, "files", { value: files, configurable: true });
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
		this: HTMLInputElement,
	) {
		input = this;
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("openWebFilePicker", () => {
	it("keeps the input in the document while open and removes it after", async () => {
		const pick = openWebFilePicker(() => {});
		expect(document.body.contains(input)).toBe(true);
		choose(["a.epub"]);
		input.dispatchEvent(new Event("change"));
		await expect(pick).resolves.toHaveLength(1);
		expect(document.body.contains(input)).toBe(false);
	});

	it("still takes the file when focus returns before change, as in Firefox", async () => {
		const pick = openWebFilePicker(() => {});
		window.dispatchEvent(new Event("focus"));
		vi.advanceTimersByTime(800);
		choose(["a.epub"]);
		input.dispatchEvent(new Event("change"));
		vi.advanceTimersByTime(FOCUS_CANCEL_GRACE_MS);
		await expect(pick).resolves.toEqual([expect.objectContaining({ name: "a.epub" })]);
	});

	it("takes files already set when the grace runs out without a change event", async () => {
		const pick = openWebFilePicker(() => {});
		window.dispatchEvent(new Event("focus"));
		choose(["a.epub"]);
		vi.advanceTimersByTime(FOCUS_CANCEL_GRACE_MS);
		await expect(pick).resolves.toHaveLength(1);
	});

	it("cancels on the cancel event, and on focus with nothing picked after the grace", async () => {
		const first = openWebFilePicker(() => {});
		input.dispatchEvent(new Event("cancel"));
		await expect(first).rejects.toThrow("CANCELLED");

		const second = openWebFilePicker(() => {});
		window.dispatchEvent(new Event("focus"));
		vi.advanceTimersByTime(FOCUS_CANCEL_GRACE_MS);
		await expect(second).rejects.toThrow("CANCELLED");
	});
});
