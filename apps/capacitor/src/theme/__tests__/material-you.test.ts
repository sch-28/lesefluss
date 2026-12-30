import { describe, expect, it } from "vitest";
import { resolveSideTheme } from "../../contexts/theme-context";
import { MATERIAL_YOU_IDS, materialYouThemes } from "../material-you";

const colors = {
	light: { background: "#fef7ff", foreground: "#1d1b20", surface: "#f3edf7", accent: "#65558f" },
	dark: { background: "#1d1b20", foreground: "#e6e0e9", surface: "#322f35", accent: "#d0bcff" },
};

describe("materialYouThemes", () => {
	it("makes a light and a dark theme from the device colours", () => {
		const themes = materialYouThemes(colors);
		expect(themes.map((t) => [t.id, t.mode, t.name])).toEqual([
			["material-you-light", "light", "Material You"],
			["material-you-dark", "dark", "Material You"],
		]);
		expect(themes[1].colors).toEqual(colors.dark);
	});

	it("makes none without dynamic colours", () => {
		expect(materialYouThemes(null)).toEqual([]);
	});
});

describe("resolveSideTheme with Material You", () => {
	it("shows Material You on its side where the device has the colours", () => {
		const side = resolveSideTheme("dark", MATERIAL_YOU_IDS.dark, materialYouThemes(colors));
		expect(side.id).toBe("material-you-dark");
		expect(side.custom?.colors).toEqual(colors.dark);
	});

	it("falls back to the side's default on the web or before Android 12", () => {
		const side = resolveSideTheme("dark", MATERIAL_YOU_IDS.dark, []);
		expect(side.custom).toBeNull();
		expect(side.id).toBe(side.base);
	});

	it("never shows one side's Material You on the other", () => {
		expect(
			resolveSideTheme("light", MATERIAL_YOU_IDS.dark, materialYouThemes(colors)).custom,
		).toBeNull();
	});
});
