import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";

const state = vi.hoisted(() => ({
	settings: {} as Record<string, unknown>,
	customThemes: [] as unknown[],
	save: vi.fn(),
}));
vi.mock("../../services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: state.settings }),
		useSaveSettings: () => ({ mutate: state.save }),
		useCustomThemes: () => ({ data: state.customThemes }),
	},
}));
const native = vi.hoisted(() => ({
	platform: "web",
	getColors: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => native.platform },
	registerPlugin: () => ({ getColors: native.getColors }),
	SystemBars: { setStyle: vi.fn() },
	SystemBarsStyle: { Dark: "DARK", Light: "LIGHT" },
}));

const { ThemeProvider, useTheme } = await import("../theme-context");

let prefersDark = false;
let listeners: (() => void)[] = [];
function setDeviceDark(dark: boolean) {
	prefersDark = dark;
	act(() => {
		for (const listener of listeners) listener();
	});
}

let theme: ReturnType<typeof useTheme> | undefined;
function Probe() {
	theme = useTheme();
	return null;
}

function baseSettings(): Record<string, unknown> {
	return {
		readerTheme: "light",
		themeMode: "system",
		themeLight: "ivory",
		themeDark: "polar-night",
		themeManual: "light",
		einkMode: false,
		appFontSize: 16,
	};
}

let view: Rendered | undefined;
beforeEach(() => {
	state.settings = baseSettings();
	listeners = [];
	prefersDark = false;
	vi.stubGlobal("matchMedia", () => ({
		get matches() {
			return prefersDark;
		},
		addEventListener: (_: string, listener: () => void) => listeners.push(listener),
		removeEventListener: (_: string, listener: () => void) => {
			listeners = listeners.filter((l) => l !== listener);
		},
	}));
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.unstubAllGlobals();
	state.save.mockClear();
	state.settings = baseSettings();
});

async function mount() {
	view = await render(
		<ThemeProvider>
			<Probe />
		</ThemeProvider>,
	);
}

describe("System theme", () => {
	it("shows the chosen light and dark themes as the device switches, without a restart or a save", async () => {
		await mount();
		expect(theme?.theme).toBe("ivory");
		expect(document.documentElement.classList.contains("theme-ivory")).toBe(true);
		setDeviceDark(true);
		expect(theme?.theme).toBe("polar-night");
		expect(theme?.activeSide).toBe("dark");
		expect(document.documentElement.classList.contains("dark")).toBe(true);
		expect(document.documentElement.classList.contains("theme-polar-night")).toBe(true);
		expect(document.documentElement.classList.contains("theme-ivory")).toBe(false);
		setDeviceDark(false);
		expect(theme?.theme).toBe("ivory");
		expect(state.save).not.toHaveBeenCalled();
	});

	it("makes a pick that side's theme and stays in System", async () => {
		await mount();
		act(() => theme?.setTheme("terminal"));
		expect(state.save).toHaveBeenCalledWith({ themeDark: "terminal", readerTheme: "dark" });
	});

	it("writes the older apps' theme only when it changes", async () => {
		await mount();
		act(() => theme?.setTheme("solarized-light"));
		expect(state.save).toHaveBeenCalledWith({ themeLight: "solarized-light" });
	});

	it("is not in effect while the mode is fixed, and a pick of the other side never moves it", async () => {
		state.settings = { ...state.settings, themeMode: "manual" };
		await mount();
		setDeviceDark(true);
		expect(theme?.theme).toBe("ivory");
		expect(theme?.appearanceMode).toBe("light");
		act(() => theme?.setTheme("high-contrast"));
		expect(state.save).toHaveBeenCalledWith({
			themeDark: "high-contrast",
			readerTheme: "high-contrast",
		});
	});

	it("is set and left through the mode control", async () => {
		await mount();
		expect(theme?.appearanceMode).toBe("system");
		act(() => theme?.setAppearanceMode("dark"));
		expect(state.save).toHaveBeenCalledWith({ themeMode: "manual", themeManual: "dark" });
		act(() => theme?.setAppearanceMode("system"));
		expect(state.save).toHaveBeenCalledTimes(1);
	});

	it("gives way to e-ink mode", async () => {
		state.settings = { ...state.settings, einkMode: true };
		await mount();
		setDeviceDark(true);
		expect(theme?.theme).toBe("light");
	});
});

describe("Custom themes", () => {
	const dusk = {
		id: "custom:dusk",
		name: "Dusk",
		mode: "dark",
		colors: { background: "#101418", foreground: "#e6e1d8", surface: "#1a2026", accent: "#7fb0d8" },
	};
	const html = () => document.documentElement;
	afterEach(() => {
		state.customThemes = [];
	});

	it("paints the chosen custom theme on its side and drops it on the other", async () => {
		state.customThemes = [dusk];
		state.settings = { ...state.settings, themeDark: dusk.id };
		await mount();
		expect(html().style.getPropertyValue("--background")).toBe("");
		setDeviceDark(true);
		expect(theme?.customTheme?.id).toBe(dusk.id);
		expect(theme?.selectedTheme).toBe(dusk.id);
		expect(theme?.themeLabel).toBe("Dusk");
		expect(html().classList.contains("dark")).toBe(true);
		expect(html().style.getPropertyValue("--background")).toBe("#101418");
		expect(document.body.style.getPropertyValue("--primary")).toBe("#7fb0d8");
		expect(document.body.style.backgroundColor).toBe("#101418");
		setDeviceDark(false);
		expect(theme?.customTheme).toBeNull();
		expect(html().style.getPropertyValue("--background")).toBe("");
		expect(document.body.style.getPropertyValue("--primary")).toBe("");
		expect(document.body.style.backgroundColor).toBe("");
	});

	it("falls back to the side's default when the chosen theme is gone", async () => {
		state.settings = { ...state.settings, themeDark: "custom:gone" };
		await mount();
		setDeviceDark(true);
		expect(theme?.customTheme).toBeNull();
		expect(theme?.themeDark).toBe(theme?.theme);
		expect(html().style.getPropertyValue("--background")).toBe("");
	});

	it("saves a custom pick on its own side, and ignores an unknown id", async () => {
		state.customThemes = [dusk];
		await mount();
		act(() => theme?.setTheme(dusk.id));
		expect(state.save).toHaveBeenCalledWith({ themeDark: dusk.id, readerTheme: "dark" });
		act(() => theme?.setTheme("custom:unknown"));
		expect(state.save).toHaveBeenCalledTimes(1);
	});

	it("gives way to e-ink mode", async () => {
		state.customThemes = [dusk];
		state.settings = { ...state.settings, themeDark: dusk.id, einkMode: true };
		await mount();
		setDeviceDark(true);
		expect(theme?.customTheme).toBeNull();
		expect(html().style.getPropertyValue("--background")).toBe("");
	});
});

describe("Material You", () => {
	const colors = {
		light: { background: "#fef7ff", foreground: "#1d1b20", surface: "#f3edf7", accent: "#65558f" },
		dark: { background: "#1d1b20", foreground: "#e6e0e9", surface: "#322f35", accent: "#d0bcff" },
	};
	const html = () => document.documentElement;
	afterEach(() => {
		native.platform = "web";
		native.getColors.mockReset();
	});

	it("paints the device's colours where Android has them, through the theme tokens", async () => {
		native.platform = "android";
		native.getColors.mockResolvedValue(colors);
		state.settings = { ...state.settings, themeDark: "material-you-dark" };
		await mount();
		await act(async () => {});
		setDeviceDark(true);
		expect(theme?.systemThemes.map((t) => t.id)).toEqual([
			"material-you-light",
			"material-you-dark",
		]);
		expect(theme?.selectedTheme).toBe("material-you-dark");
		expect(theme?.themeLabel).toBe("Material You");
		expect(html().style.getPropertyValue("--background")).toBe("#1d1b20");
		expect(document.body.style.getPropertyValue("--primary")).toBe("#d0bcff");
	});

	it("saves a pick on its side without the hard-to-read guard's arming", async () => {
		native.platform = "android";
		native.getColors.mockResolvedValue(colors);
		await mount();
		await act(async () => {});
		act(() => theme?.setTheme("material-you-light"));
		expect(state.save).toHaveBeenCalledWith({ themeLight: "material-you-light" });
	});

	it("falls back to the side's default below Android 12 and on the web", async () => {
		native.platform = "android";
		native.getColors.mockResolvedValue({});
		state.settings = { ...state.settings, themeDark: "material-you-dark" };
		await mount();
		await act(async () => {});
		setDeviceDark(true);
		expect(theme?.systemThemes).toEqual([]);
		expect(theme?.customTheme).toBeNull();
		expect(theme?.theme).toBe("dark");
		expect(html().style.getPropertyValue("--background")).toBe("");

		view?.unmount();
		native.platform = "web";
		await mount();
		setDeviceDark(true);
		expect(native.getColors).toHaveBeenCalledTimes(1);
		expect(theme?.customTheme).toBeNull();
	});

	it("keeps its own grey palette in e-ink mode", async () => {
		native.platform = "android";
		native.getColors.mockResolvedValue(colors);
		state.settings = { ...state.settings, themeDark: "material-you-dark", einkMode: true };
		await mount();
		await act(async () => {});
		setDeviceDark(true);
		expect(theme?.customTheme).toBeNull();
		expect(html().style.getPropertyValue("--background")).toBe("");
	});
});
