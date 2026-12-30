import { afterEach, describe, expect, it } from "vitest";
import {
	activeSideFor,
	appearanceModeFor,
	applyAppearance,
	applyThemeColor,
	focalLetterColorFor,
	isDarkTheme,
	resolveSideTheme,
	sideThemeFor,
	systemBarsStyleFor,
	themeClasses,
	themeColorFor,
	themeModeFor,
	themeSideFor,
} from "../theme-context";

describe("system theme mode", () => {
	it("shows the device's side while the mode follows it", () => {
		expect(activeSideFor("system", "light", true)).toBe("dark");
		expect(activeSideFor("system", "dark", false)).toBe("light");
	});

	it("shows the fixed side when the mode is manual", () => {
		expect(activeSideFor("manual", "light", true)).toBe("light");
		expect(activeSideFor("manual", "dark", false)).toBe("dark");
	});

	it("reads anything but system as manual, today's behaviour", () => {
		expect(themeModeFor(undefined)).toBe("manual");
		expect(themeModeFor("auto")).toBe("manual");
		expect(themeModeFor("system")).toBe("system");
	});

	it("reads an unknown fixed side as dark, the old default", () => {
		expect(themeSideFor("light")).toBe("light");
		expect(themeSideFor(undefined)).toBe("dark");
		expect(themeSideFor("scheduled")).toBe("dark");
	});

	it("shows the schedule's side in the scheduled mode, whatever the device prefers", () => {
		expect(activeSideFor("scheduled", "light", false, "dark")).toBe("dark");
		expect(activeSideFor("scheduled", "dark", true, "light")).toBe("light");
		expect(themeModeFor("scheduled")).toBe("scheduled");
		expect(appearanceModeFor("scheduled", "dark")).toBe("scheduled");
	});

	it("caches the set times for the first paint only while scheduled", () => {
		applyAppearance("dark", 16, false, {
			mode: "scheduled",
			light: "light",
			dark: "dark",
			schedule: { from: "22:30", to: "06:15" },
		});
		expect(localStorage.getItem("app-theme-schedule")).toBe("22:30-06:15");
		applyAppearance("dark", 16, false, { mode: "system", light: "light", dark: "dark" });
		expect(localStorage.getItem("app-theme-schedule")).toBeNull();
	});

	it("shows the mode and the fixed side as one choice", () => {
		expect(appearanceModeFor("system", "light")).toBe("system");
		expect(appearanceModeFor("manual", "light")).toBe("light");
		expect(appearanceModeFor("manual", "dark")).toBe("dark");
	});

	it("caches the mode and both sides' themes for the first paint", () => {
		applyAppearance("dark", 16, false, { mode: "system", light: "ivory", dark: "terminal" });
		expect(localStorage.getItem("app-theme-mode")).toBe("system");
		expect(localStorage.getItem("app-theme-light")).toBe("ivory");
		expect(localStorage.getItem("app-theme-dark")).toBe("terminal");
		applyAppearance("dark", 16, false);
		expect(localStorage.getItem("app-theme-mode")).toBe("manual");
	});
});

describe("sideThemeFor", () => {
	it("reads a theme from a newer app version as the side's default", () => {
		expect(sideThemeFor("dark", "contrast")).toBe("dark");
		expect(sideThemeFor("light", "paper")).toBe("light");
	});

	it("keeps a known theme of the side and refuses one of the other side", () => {
		expect(sideThemeFor("light", "sepia")).toBe("sepia");
		expect(sideThemeFor("dark", "high-contrast")).toBe("high-contrast");
		expect(sideThemeFor("light", "polar-night")).toBe("light");
		expect(sideThemeFor("dark", "ivory")).toBe("dark");
	});
});

describe("resolveSideTheme", () => {
	const dusk = {
		id: "custom:00000000-0000-4000-8000-0000000000aa",
		name: "Dusk",
		mode: "dark" as const,
		colors: { background: "#101418", foreground: "#e6e1d8", surface: "#1a2026", accent: "#7fb0d8" },
	};

	it("shows a synced custom theme this device holds", () => {
		expect(resolveSideTheme("dark", dusk.id, [dusk])).toMatchObject({ id: dusk.id, custom: dusk });
	});

	it("shows the side's default for a custom theme this device lacks or holds for the other side", () => {
		expect(resolveSideTheme("dark", dusk.id, [])).toEqual({
			id: "dark",
			base: "dark",
			custom: null,
		});
		expect(resolveSideTheme("light", dusk.id, [dusk])).toEqual({
			id: "light",
			base: "light",
			custom: null,
		});
	});
});

describe("high contrast counts as dark", () => {
	it("puts the dark class next to its own", () => {
		expect(themeClasses("high-contrast")).toEqual(["dark", "high-contrast"]);
		expect(themeClasses("sepia")).toEqual(["theme-sepia"]);
	});

	it("never puts the bare sepia class on the page, which Tailwind turns into a filter", () => {
		document.documentElement.classList.add("sepia");
		applyAppearance("sepia", 16, false);
		expect(document.documentElement.classList.contains("sepia")).toBe(false);
		expect(document.body.classList.contains("theme-sepia")).toBe(true);
		applyAppearance("light", 16, false);
		expect(document.body.classList.contains("theme-sepia")).toBe(false);
	});

	it("is dark for charts", () => {
		expect(isDarkTheme("high-contrast")).toBe(true);
		expect(isDarkTheme("dark")).toBe(true);
		expect(isDarkTheme("light")).toBe(false);
		expect(isDarkTheme("terminal")).toBe(true);
		expect(isDarkTheme("ivory")).toBe(false);
	});
});

describe("systemBarsStyleFor", () => {
	it("gives light bar icons on the dark themes and dark icons on light and sepia", () => {
		expect(systemBarsStyleFor("dark")).toBe("DARK");
		expect(systemBarsStyleFor("high-contrast")).toBe("DARK");
		expect(systemBarsStyleFor("light")).toBe("LIGHT");
		expect(systemBarsStyleFor("sepia")).toBe("LIGHT");
	});
});

describe("focalLetterColorFor", () => {
	it("lightens only the presets under 7:1 on black, only in high contrast", () => {
		expect(focalLetterColorFor("#ff0000", "high-contrast")).toBe("#ff6b6b");
		expect(focalLetterColorFor("#448AFF", "high-contrast")).toBe("#82b1ff");
		expect(focalLetterColorFor("#ffcc00", "high-contrast")).toBe("#ffcc00");
		expect(focalLetterColorFor("#ff0000", "dark")).toBe("#ff0000");
	});
});

describe("theme color", () => {
	afterEach(() => {
		document.head.querySelector('meta[name="theme-color"]')?.remove();
	});

	it("follows the theme, and e-ink paints white", () => {
		expect(themeColorFor("dark", false)).toBe("#0c0d0e");
		expect(themeColorFor("sepia", false)).toBe("#c4b081");
		expect(themeColorFor("dark", true)).toBe("#ffffff");
	});

	it("rewrites the theme-color meta when the theme changes", () => {
		const meta = document.createElement("meta");
		meta.name = "theme-color";
		meta.content = "#fdfcfb";
		document.head.append(meta);
		applyAppearance("high-contrast", 16, false);
		expect(meta.content).toBe("#000000");
		applyAppearance("sepia", 16, true);
		expect(meta.content).toBe("#ffffff");
	});

	it("does nothing without the meta, as in the Android build", () => {
		expect(() => applyThemeColor("#000000")).not.toThrow();
		expect(document.head.querySelector('meta[name="theme-color"]')).toBeNull();
	});
});
