import { describe, expect, it } from "vitest";
import { hyprlandBindLine, isValidAccelerator } from "./accelerator";

describe("isValidAccelerator", () => {
	it.each([
		"Control+Alt+L",
		"Alt+Shift+F5",
		"Super+Space",
		"Control+Shift+Super+K",
		"Control+1",
	])("takes %s", (value) => expect(isValidAccelerator(value)).toBe(true));

	it.each([
		["no modifier", "L"],
		["Shift only", "Shift+L"],
		["modifiers out of order", "Alt+Control+L"],
		["unknown modifier", "Hyper+L"],
		["unknown key", "Control+Alt+Ä"],
		["lower case key", "Control+Alt+l"],
		["copy", "Control+C"],
		["paste", "Control+V"],
		["window switching", "Alt+Tab"],
		["empty", ""],
		["a stray separator", "Control++L"],
	])("refuses %s", (_why, value) => expect(isValidAccelerator(value)).toBe(false));
});

describe("hyprlandBindLine", () => {
	it("spells modifiers and keys the way hyprland.conf does", () => {
		expect(hyprlandBindLine("Control+Alt+L", "lesefluss --toggle")).toBe(
			"bind = CTRL ALT, L, exec, lesefluss --toggle",
		);
		expect(hyprlandBindLine("Shift+Super+PageDown", "x")).toBe(
			"bind = SHIFT SUPER, Page_Down, exec, x",
		);
		expect(hyprlandBindLine("Alt+Space", "x")).toBe("bind = ALT, space, exec, x");
	});

	it("gives no line for something that is not an accelerator, or a command over two lines", () => {
		expect(hyprlandBindLine("L", "x")).toBeNull();
		expect(hyprlandBindLine("Control+Alt+L", "x\nexec-once = evil")).toBeNull();
	});

	it("keeps a # in the path from starting a comment, and gives no line for a $ hyprlang would expand", () => {
		expect(hyprlandBindLine("Control+Alt+L", "'/opt/a#b/lesefluss' --toggle")).toBe(
			"bind = CTRL ALT, L, exec, '/opt/a##b/lesefluss' --toggle",
		);
		expect(hyprlandBindLine("Control+Alt+L", "'/opt/$HOME/lesefluss' --toggle")).toBeNull();
	});
});
