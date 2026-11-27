import { afterEach, describe, expect, it } from "vitest";
import {
	applyAppearance,
	applyThemeColor,
	effectiveThemeFor,
	focalLetterColorFor,
	isDarkTheme,
	storedThemeFor,
	systemBarsStyleFor,
	themeClasses,
	themeColorFor,
	themeModeFor,
} from "../theme-context";

describe("system theme mode", () => {
	it("follows the device's dark or light setting over the stored theme", () => {
		expect(effectiveThemeFor("sepia", "system", true)).toBe("dark");
		expect(effectiveThemeFor("high-contrast", "system", false)).toBe("light");
	});

	it("leaves the stored theme in effect when the mode is manual", () => {
		expect(effectiveThemeFor("sepia", "manual", true)).toBe("sepia");
		expect(effectiveThemeFor("dark", "manual", false)).toBe("dark");
	});

	it("reads anything but system as manual, today's behaviour", () => {
		expect(themeModeFor(undefined)).toBe("manual");
		expect(themeModeFor("auto")).toBe("manual");
		expect(themeModeFor("system")).toBe("system");
	});

	it("caches the mode for the first paint", () => {
		applyAppearance("dark", 16, false, "system");
		expect(localStorage.getItem("app-theme-mode")).toBe("system");
		applyAppearance("dark", 16, false);
		expect(localStorage.getItem("app-theme-mode")).toBe("manual");
	});
});

describe("storedThemeFor", () => {
	it("reads a theme from a newer app version as dark", () => {
		expect(storedThemeFor("contrast")).toBe("dark");
	});

	it("keeps a known theme", () => {
		expect(storedThemeFor("sepia")).toBe("sepia");
		expect(storedThemeFor("high-contrast")).toBe("high-contrast");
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
