import { describe, expect, it } from "vitest";
import {
	computeToolbarPosition,
	placeToolbar,
	type ToolbarPositionInput,
	type WordRect,
} from "./toolbar-position";

const rect = (top: number, left: number, width = 40, height = 20): WordRect => ({
	top,
	bottom: top + height,
	left,
	right: left + width,
});

const base = (over: Partial<ToolbarPositionInput>): ToolbarPositionInput => ({
	startRect: rect(300, 100),
	endRect: rect(300, 200),
	toolbar: { width: 200, height: 56 },
	viewport: { width: 400, height: 800 },
	safeTop: 0,
	safeBottom: 0,
	...over,
});

describe("computeToolbarPosition", () => {
	it("sits above the start line, clear of the start handle", () => {
		const { top } = computeToolbarPosition(base({}));
		expect(top).toBe(300 - 10 - 4 - 56);
	});

	it("flips below the end handle when there is no room above", () => {
		const { top } = computeToolbarPosition(
			base({ startRect: rect(40, 100), endRect: rect(90, 200) }),
		);
		expect(top).toBe(110 + 30 + 4);
	});

	it("respects the top safe area when deciding whether it fits above", () => {
		const { top } = computeToolbarPosition(
			base({ startRect: rect(100, 100), endRect: rect(100, 200), safeTop: 40 }),
		);
		expect(top).toBe(120 + 30 + 4);
	});

	it("pins above the bottom safe area when neither side fits", () => {
		const { top } = computeToolbarPosition(
			base({ startRect: rect(20, 100), endRect: rect(760, 200), safeBottom: 24 }),
		);
		expect(top).toBe(800 - 24 - 12 - 56);
	});

	it("centres on the selection", () => {
		const { left } = computeToolbarPosition(base({}));
		expect(left).toBe((100 + 240) / 2 - 100);
	});

	it("clamps to the left edge", () => {
		const { left } = computeToolbarPosition(
			base({ startRect: rect(300, 0, 20), endRect: rect(300, 10, 20) }),
		);
		expect(left).toBe(12);
	});

	it("clamps to the right edge", () => {
		const { left } = computeToolbarPosition(
			base({ startRect: rect(300, 360, 30), endRect: rect(300, 370, 30) }),
		);
		expect(left).toBe(400 - 12 - 200);
	});

	it("follows the new viewport after a resize or rotation", () => {
		const selection = { startRect: rect(300, 300, 30), endRect: rect(300, 320, 30) };
		const wide = computeToolbarPosition(
			base({ ...selection, viewport: { width: 800, height: 800 } }),
		);
		expect(wide.left).toBe((300 + 350) / 2 - 100);
		// Narrower: the same words now sit at the right edge and the toolbar is clamped.
		const narrow = computeToolbarPosition(
			base({ ...selection, viewport: { width: 400, height: 800 } }),
		);
		expect(narrow.left).toBe(400 - 12 - 200);
		// Landscape: the words moved up and there is no room above, so it flips below.
		const landscape = computeToolbarPosition(
			base({
				startRect: rect(60, 100),
				endRect: rect(60, 200),
				viewport: { width: 800, height: 400 },
			}),
		);
		expect(landscape.top).toBe(80 + 30 + 4);
	});
});

describe("placeToolbar", () => {
	it("keeps a toolbar pinned to the bottom above the inset its scroll-margin carries", () => {
		const toolbar = document.createElement("div");
		toolbar.style.scrollMarginTop = "24px";
		toolbar.style.scrollMarginBottom = "48px";
		Object.defineProperty(toolbar, "offsetWidth", { value: 200 });
		Object.defineProperty(toolbar, "offsetHeight", { value: 56 });
		document.body.append(toolbar);
		const line = rect(window.innerHeight / 2 - 10, 100, 40, 20);
		const tall = { ...line, top: 0, bottom: window.innerHeight };
		placeToolbar(toolbar, tall, tall);
		const pinned = Number.parseFloat(toolbar.style.top);
		toolbar.style.scrollMarginBottom = "0px";
		placeToolbar(toolbar, tall, tall);
		expect(Number.parseFloat(toolbar.style.top) - pinned).toBe(48);
		toolbar.remove();
	});

	it("goes below a selection that would put it over the browse strip (LESE-277)", () => {
		const toolbar = document.createElement("div");
		Object.defineProperty(toolbar, "offsetWidth", { value: 200 });
		Object.defineProperty(toolbar, "offsetHeight", { value: 40 });
		const strip = document.createElement("div");
		strip.setAttribute("data-browse-strip", "");
		strip.getBoundingClientRect = () => new DOMRect(0, 48, 400, 30);
		document.body.append(toolbar);
		const line = rect(140, 100);
		placeToolbar(toolbar, line, line);
		expect(Number.parseFloat(toolbar.style.top), "above the line").toBe(140 - 10 - 4 - 40);
		document.body.append(strip);
		placeToolbar(toolbar, line, line);
		expect(Number.parseFloat(toolbar.style.top), "below the end handle").toBe(160 + 30 + 4);
		strip.remove();
		toolbar.remove();
	});
});
