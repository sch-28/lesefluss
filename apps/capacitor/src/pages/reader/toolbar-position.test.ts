import { describe, expect, it } from "vitest";
import {
	ANDROID_SELECTION_MENU,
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

describe("computeToolbarPosition with a system selection menu", () => {
	const menu = ANDROID_SELECTION_MENU;

	it("leaves the slot above to the menu and sits below the end handle", () => {
		const { top } = computeToolbarPosition(
			base({ startRect: rect(300, 100), endRect: rect(340, 200), systemMenu: menu }),
		);
		expect(top).toBe(360 + 30 + 4);
	});

	it("goes over the menu above the selection when there is no room below", () => {
		const { top } = computeToolbarPosition(
			base({ startRect: rect(700, 100), endRect: rect(740, 200), systemMenu: menu }),
		);
		expect(top).toBe(700 - menu - 4 - 56);
		expect(top + 56).toBeLessThanOrEqual(700 - menu);
	});

	it("takes the slot above when the menu drops below a selection near the top", () => {
		const { top } = computeToolbarPosition(
			base({ startRect: rect(90, 100), endRect: rect(90, 200), safeTop: 40, systemMenu: menu }),
		);
		expect(90 - 40).toBeLessThan(menu);
		// The toolbar needs 70px above the line plus the 12px edge; 50px is not enough.
		expect(top).toBe(110 + 30 + 4 + menu);
	});

	it("stays above a near-top selection when a short toolbar fits there", () => {
		const { top } = computeToolbarPosition(
			base({
				startRect: rect(100, 100),
				endRect: rect(100, 200),
				toolbar: { width: 200, height: 30 },
				safeTop: 40,
				systemMenu: menu,
			}),
		);
		expect(top).toBe(100 - 10 - 4 - 30);
	});

	it("trusts the menu above only 16px past its height, where the line box can't tip it below", () => {
		const at = computeToolbarPosition(
			base({ startRect: rect(120, 100), endRect: rect(120, 200), safeTop: 40, systemMenu: menu }),
		);
		expect(at.top).toBe(140 + 30 + 4);
		const under = computeToolbarPosition(
			base({ startRect: rect(119, 100), endRect: rect(119, 200), safeTop: 40, systemMenu: menu }),
		);
		expect(under.top).toBe(139 + 30 + 4 + menu);
	});

	it("in that band clears the menu on both sides and never takes the slot above", () => {
		const { top } = computeToolbarPosition(
			base({
				startRect: rect(110, 100),
				endRect: rect(110, 200),
				toolbar: { width: 200, height: 30 },
				safeTop: 40,
				systemMenu: menu,
			}),
		);
		expect(top).toBe(130 + 30 + 4 + menu);
		expect(top).toBeGreaterThanOrEqual(130 + 30 + menu);
	});

	it("covers a multi-line selection from its first to its last line", () => {
		const { top } = computeToolbarPosition(
			base({ startRect: rect(200, 100), endRect: rect(420, 20), systemMenu: menu }),
		);
		expect(top).toBe(440 + 30 + 4);
	});

	it("pins to the bottom when the selection fills the screen", () => {
		const { top } = computeToolbarPosition(
			base({
				startRect: rect(50, 100),
				endRect: rect(760, 200),
				safeBottom: 24,
				systemMenu: menu,
			}),
		);
		expect(top).toBe(800 - 24 - 12 - 56);
	});

	it("is Android's 48dp menu row with an 8dp margin on both sides", () => {
		expect(ANDROID_SELECTION_MENU).toBe(64);
	});

	it("decides the menu's side from the first selected line, not the last", () => {
		const { top } = computeToolbarPosition(
			base({ startRect: rect(60, 100), endRect: rect(300, 200), safeTop: 0, systemMenu: menu }),
		);
		expect(top).toBe(320 + 30 + 4 + menu);
	});

	it("pins to the bottom when the menu is above and neither below nor over it fits", () => {
		const { top } = computeToolbarPosition(
			base({ startRect: rect(100, 100), endRect: rect(760, 200), systemMenu: menu }),
		);
		expect(top).toBe(800 - 12 - 56);
	});

	it("keeps the slot above with a system menu of 0", () => {
		const { top } = computeToolbarPosition(base({ systemMenu: 0 }));
		expect(top).toBe(300 - 10 - 4 - 56);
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
});
