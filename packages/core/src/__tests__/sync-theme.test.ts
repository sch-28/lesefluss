import { describe, expect, it } from "vitest";
import { SYNCED_SETTING_KEYS } from "../settings";
import {
	CUSTOM_THEMES_PUSH_MAX,
	SyncCustomThemeSchema,
	SyncPayloadSchema,
	SyncPushSchema,
} from "../sync";

const theme = {
	themeId: "custom:0b7a3c1e-2f4d-4a5b-9c6d-7e8f9a0b1c2d",
	name: "Dusk",
	mode: "dark",
	colors: { background: "#101418", foreground: "#e6e1d8", surface: "#1a2026", accent: "#7fb0d8" },
	deleted: false,
	createdAt: 1_000,
	updatedAt: 2_000,
};

describe("synced light and dark themes", () => {
	const settings = SyncPushSchema.shape.settings;

	it("carries any well-formed theme id, built-in, custom, or one from a newer version", () => {
		const parsed = settings.parse({
			updatedAt: 1,
			themeLight: "paper-2",
			themeDark: theme.themeId,
		});
		expect(parsed).toMatchObject({ themeLight: "paper-2", themeDark: theme.themeId });
	});

	it("drops an id that is no theme id and keeps the rest of the push", () => {
		const parsed = settings.parse({
			updatedAt: 1,
			themeLight: "<script>",
			themeDark: "x".repeat(65),
			readerTheme: "dark",
		});
		expect(parsed).not.toHaveProperty("themeLight");
		expect(parsed).not.toHaveProperty("themeDark");
		expect(parsed).toMatchObject({ readerTheme: "dark" });
	});

	it("never sends an older client a theme beyond the four it knows", () => {
		expect(settings.parse({ updatedAt: 1, readerTheme: "ivory" })).not.toHaveProperty(
			"readerTheme",
		);
	});
});

describe("SyncCustomThemeSchema", () => {
	it("takes a theme as a theme file holds it", () => {
		expect(SyncCustomThemeSchema.parse(theme)).toEqual(theme);
	});

	it("refuses anything but four hex colours, a custom id and a side", () => {
		const bad = [
			{ ...theme, colors: { ...theme.colors, accent: "red;}body{x" } },
			{ ...theme, colors: { ...theme.colors, extra: "#000000" } },
			{ ...theme, themeId: "custom:../../etc" },
			{ ...theme, mode: "sepia" },
			{ ...theme, name: "" },
		];
		for (const row of bad) expect(SyncCustomThemeSchema.safeParse(row).success).toBe(false);
	});

	it("bounds how many themes one push carries", () => {
		const list = SyncPayloadSchema.shape.customThemes;
		expect(list.safeParse(Array(CUSTOM_THEMES_PUSH_MAX).fill(theme)).success).toBe(true);
		expect(list.safeParse(Array(CUSTOM_THEMES_PUSH_MAX + 1).fill(theme)).success).toBe(false);
	});
});

describe("what each device keeps for itself", () => {
	it("syncs the light and dark picks but never the mode, the set times or the kept themes", () => {
		expect(SYNCED_SETTING_KEYS).toEqual(expect.arrayContaining(["themeLight", "themeDark"]));
		for (const key of ["themeMode", "themeScheduleFrom", "themeScheduleTo", "themeKept"]) {
			expect(SYNCED_SETTING_KEYS).not.toContain(key);
		}
	});
});
