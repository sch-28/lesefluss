import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	EINK_BACKGROUND,
	THEME_REGISTRY,
	withBootThemeCss,
	withBootThemes,
} from "../../theme/registry";

const html = withBootThemeCss(readFileSync(resolve(__dirname, "../../index.html"), "utf8"));
const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
const themeScript = withBootThemes(readFileSync(resolve(__dirname, "../../boot/theme.js"), "utf8"));

function runThemeScript(cache: Record<string, string>, prefersDark = false) {
	document.documentElement.className = "";
	document.head.innerHTML = `<meta name="theme-color" content="#fdfcfb"><style>${style}</style>`;
	localStorage.clear();
	for (const [key, value] of Object.entries(cache)) localStorage.setItem(key, value);
	vi.stubGlobal(
		"matchMedia",
		vi.fn((query: string) => ({
			matches: query.includes("dark") && prefersDark,
			addEventListener: () => {},
		})),
	);
	new Function(themeScript)();
	return {
		classes: [...document.documentElement.classList].filter((c) => c !== "reduce-motion"),
		themeColor: document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content,
		background: getComputedStyle(document.documentElement).backgroundColor,
	};
}

/** The computed form of a colour, to compare with what the page's style paints. */
function computed(color: string) {
	const probe = document.createElement("div");
	probe.style.backgroundColor = color;
	document.body.append(probe);
	const value = getComputedStyle(probe).backgroundColor;
	probe.remove();
	return value;
}

describe("first paint before the app loads", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		document.documentElement.className = "";
		localStorage.clear();
	});

	it("puts every registry theme's classes, title bar colour and background on the page", () => {
		for (const theme of THEME_REGISTRY) {
			const painted = runThemeScript({ "app-theme": theme.id });
			expect(painted.classes, theme.id).toEqual(theme.classes);
			expect(painted.themeColor, theme.id).toBe(theme.background);
			expect(painted.background, theme.id).toBe(computed(theme.background));
		}
	});

	it("paints e-ink in its white over any theme", () => {
		const painted = runThemeScript({ "app-theme": "dark", "app-eink": "1" });
		expect(painted.classes).toEqual(["light", "eink"]);
		expect(painted.themeColor).toBe(EINK_BACKGROUND);
		expect(painted.background).toBe(computed(EINK_BACKGROUND));
	});

	it("follows the system's light or dark in the system mode, and on a first start", () => {
		const system = runThemeScript({ "app-theme": "sepia", "app-theme-mode": "system" }, true);
		expect(system.classes).toEqual(["dark"]);
		expect(runThemeScript({}, false).classes).toEqual(["light"]);
	});

	it("paints the chosen theme of the device's side in the system mode", () => {
		const cache = {
			"app-theme": "light",
			"app-theme-mode": "system",
			"app-theme-light": "ivory",
			"app-theme-dark": "polar-night",
		};
		expect(runThemeScript(cache, true).classes).toEqual(["dark", "theme-polar-night"]);
		expect(runThemeScript(cache, false).classes).toEqual(["theme-ivory"]);
	});

	describe("scheduled mode", () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		const cache = {
			"app-theme": "light",
			"app-theme-mode": "scheduled",
			"app-theme-schedule": "21:00-07:00",
			"app-theme-light": "ivory",
			"app-theme-dark": "polar-night",
		};
		const at = (hour: number, minute = 0) => {
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(new Date(2026, 11, 13, hour, minute));
		};

		it("paints the dark side inside an overnight window, either side of midnight", () => {
			at(23);
			expect(runThemeScript(cache).classes).toEqual(["dark", "theme-polar-night"]);
			at(6, 59);
			expect(runThemeScript(cache).classes).toEqual(["dark", "theme-polar-night"]);
		});

		it("paints the light side outside it, whatever the device prefers", () => {
			at(7);
			expect(runThemeScript(cache, true).classes).toEqual(["theme-ivory"]);
			at(20, 59);
			expect(runThemeScript(cache, true).classes).toEqual(["theme-ivory"]);
		});

		it("keeps the last painted theme when the set times are unreadable", () => {
			at(23);
			const broken = { ...cache, "app-theme-schedule": "late" };
			expect(runThemeScript(broken).classes).toEqual(["light"]);
		});
	});
});
