import { describe, expect, it } from "vitest";
import { fromReadingStart, keyTurn, readsRightToLeft, turnOfSide } from "../page-direction";

const section = (...dirs: (string | null)[]) => {
	const el = document.createElement("div");
	for (const dir of dirs) {
		const block = el.appendChild(document.createElement("p"));
		if (dir) block.setAttribute("dir", dir);
	}
	return el;
};
const key = (k: string, shiftKey = false) => new KeyboardEvent("keydown", { key: k, shiftKey });

describe("a page section's reading direction (LESE-335)", () => {
	it("reads right to left when most blocks that name a direction name rtl", () => {
		expect(readsRightToLeft(section("rtl", null, "rtl", "ltr"))).toBe(true);
		expect(readsRightToLeft(section("rtl", "ltr"))).toBe(false);
		expect(readsRightToLeft(section(null, null))).toBe(false);
	});

	it("turns on from the left side and the left arrow in a right-to-left section", () => {
		expect(turnOfSide(-1, true)).toBe(1);
		expect(turnOfSide(1, true)).toBe(-1);
		expect(turnOfSide(1, false)).toBe(1);
		expect(keyTurn(key("ArrowLeft"), true)).toBe(1);
		expect(keyTurn(key("ArrowRight"), true)).toBe(-1);
		expect(keyTurn(key("ArrowRight"), false)).toBe(1);
	});

	it("keeps the page keys and space in reading order either way", () => {
		for (const rtl of [false, true]) {
			expect(keyTurn(key("PageDown"), rtl)).toBe(1);
			expect(keyTurn(key(" "), rtl)).toBe(1);
			expect(keyTurn(key("PageUp"), rtl)).toBe(-1);
			expect(keyTurn(key(" ", true), rtl)).toBe(-1);
			expect(keyTurn(key("a"), rtl)).toBeNull();
		}
	});

	it("measures a box from the side its section starts at", () => {
		const box = new DOMRect(0, 0, 900, 600);
		const word = new DOMRect(800, 10, 40, 20);
		expect(fromReadingStart(word, box, false)).toBe(820);
		expect(fromReadingStart(word, box, true)).toBe(80);
	});
});
