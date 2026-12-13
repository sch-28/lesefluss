import { describe, expect, it } from "vitest";
import {
	parseThemeFile,
	serializeThemeFile,
	THEME_FILE_MAX_BYTES,
	THEME_NAME_MAX,
	themeFileName,
} from "../theme-file";

const theme = {
	name: "Harbour night",
	mode: "dark" as const,
	colors: { background: "#0c1a2b", foreground: "#e8eef5", surface: "#13253a", accent: "#f2a65a" },
};
const file = (patch: Record<string, unknown> = {}) =>
	JSON.stringify({ format: "lesefluss-theme", version: 1, ...theme, ...patch });

describe("theme files", () => {
	it("round-trips a theme", () => {
		expect(parseThemeFile(serializeThemeFile(theme))).toEqual({ ok: true, theme });
	});

	it("lowercases colours and cleans the name", () => {
		const parsed = parseThemeFile(
			file({ name: "  Night‮\u0007  owl ", colors: { ...theme.colors, accent: "#F2A65A" } }),
		);
		expect(parsed).toEqual({
			ok: true,
			theme: { ...theme, name: "Night owl", colors: theme.colors },
		});
	});

	it.each([
		["too-large", "x".repeat(THEME_FILE_MAX_BYTES + 1)],
		["not-json", "{ format: lesefluss"],
		["not-a-theme", "[1,2]"],
		["not-a-theme", "null"],
		["not-a-theme", file({ format: "vscode-theme" })],
		["newer-version", file({ version: 2 })],
		["invalid", file({ version: 0 })],
		["invalid", file({ extra: true })],
		["invalid", file({ colors: { ...theme.colors, sepia: "#000000" } })],
		["invalid", file({ colors: { ...theme.colors, accent: "red" } })],
		["invalid", file({ colors: { ...theme.colors, accent: "url(x)" } })],
		["invalid", file({ colors: { ...theme.colors, accent: "#fff;}" } })],
		["invalid", file({ colors: { background: "#000000" } })],
		["invalid", file({ mode: "sepia" })],
		["invalid", file({ name: "\u0007 " })],
		["invalid", file({ name: "x".repeat(THEME_NAME_MAX + 1) })],
	])("refuses %s: %s", (error, text) => {
		expect(parseThemeFile(text)).toEqual({ ok: false, error });
	});

	it("names the file after the theme", () => {
		expect(themeFileName("Harbour night!")).toBe("harbour-night.lesefluss-theme.json");
	});
});
