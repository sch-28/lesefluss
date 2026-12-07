import { describe, expect, it } from "vitest";
import { acceleratorChips, acceleratorFromKeyChord } from "./accelerator";

const chord = (
	code: string,
	mods: Partial<Record<"ctrl" | "alt" | "shift" | "meta", boolean>> = {},
	key = "x",
) => ({
	key,
	code,
	ctrlKey: !!mods.ctrl,
	altKey: !!mods.alt,
	shiftKey: !!mods.shift,
	metaKey: !!mods.meta,
});

describe("acceleratorFromKeyChord", () => {
	it("spells modifiers in the order the main process expects, the key by its position", () => {
		expect(acceleratorFromKeyChord(chord("KeyL", { ctrl: true, alt: true }, "ﬁ"))).toBe(
			"Control+Alt+L",
		);
		expect(acceleratorFromKeyChord(chord("Digit3", { meta: true, shift: true }, "#"))).toBe(
			"Shift+Super+3",
		);
		expect(acceleratorFromKeyChord(chord("ArrowUp", { alt: true }))).toBe("Alt+Up");
		expect(acceleratorFromKeyChord(chord("F12", { ctrl: true }))).toBe("Control+F12");
		expect(acceleratorFromKeyChord(chord("NumpadEnter", { ctrl: true }))).toBe("Control+Return");
	});

	it("waits while only modifiers are held, and ignores keys a shortcut cannot use", () => {
		expect(acceleratorFromKeyChord(chord("ControlLeft", { ctrl: true }, "Control"))).toBeNull();
		expect(acceleratorFromKeyChord(chord("AltRight", { alt: true }, "AltGraph"))).toBeNull();
		expect(acceleratorFromKeyChord(chord("Semicolon", { ctrl: true }, ";"))).toBeNull();
	});
});

describe("acceleratorChips", () => {
	it("shows short keycap labels", () => {
		expect(acceleratorChips("Control+Alt+L")).toEqual(["Ctrl", "Alt", "L"]);
		expect(acceleratorChips("Shift+Super+PageDown")).toEqual(["Shift", "Super", "PgDn"]);
		expect(acceleratorChips("")).toEqual([]);
	});
});
