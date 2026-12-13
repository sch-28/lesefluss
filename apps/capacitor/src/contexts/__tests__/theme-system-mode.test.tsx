import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";

const state = vi.hoisted(() => ({
	settings: {} as Record<string, unknown>,
	save: vi.fn(),
}));
vi.mock("../../services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: state.settings }),
		useSaveSettings: () => ({ mutate: state.save }),
	},
}));
vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false },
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
