import { afterEach, describe, expect, it } from "vitest";
import {
	clampPaneWidth,
	PANE_DEFAULT_PX,
	PANE_MAX_PX,
	PANE_MIN_PX,
	setPanePrefs,
} from "../reader-pane-prefs";

const KEY = "lesefluss:reader-pane";
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? "null");

afterEach(() => localStorage.clear());

describe("the side pane's width", () => {
	it("stays between its limits and leaves the text 600 px", () => {
		expect(clampPaneWidth(100, 1920)).toBe(PANE_MIN_PX);
		expect(clampPaneWidth(900, 1920)).toBe(PANE_MAX_PX);
		expect(clampPaneWidth(500, 1000)).toBe(400);
		expect(960 - clampPaneWidth(PANE_MAX_PX, 960)).toBeGreaterThanOrEqual(600);
	});
});

describe("the side pane's preferences", () => {
	it("keep what a change does not name", () => {
		setPanePrefs({ isPinned: true, isOpen: true, tab: "glossary" });
		setPanePrefs({ width: 420 });
		expect(stored()).toEqual({ isPinned: true, isOpen: true, tab: "glossary", width: 420 });
	});

	it.each([
		"not json",
		"null",
		'{"isPinned":"yes","width":"wide","tab":"gone"}',
	])("fall back to the drawer on damaged storage: %s", (raw) => {
		localStorage.setItem(KEY, raw);
		setPanePrefs({});
		expect(stored()).toEqual({
			isPinned: false,
			isOpen: false,
			tab: null,
			width: PANE_DEFAULT_PX,
		});
	});
});
