import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";

const state = vi.hoisted(() => ({
	settings: {
		readerTheme: "sepia",
		themeMode: "system",
		einkMode: false,
		appFontSize: 16,
	} as Record<string, unknown>,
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

let view: Rendered | undefined;
beforeEach(() => {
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
	state.settings = { readerTheme: "sepia", themeMode: "system", einkMode: false, appFontSize: 16 };
});

async function mount() {
	view = await render(
		<ThemeProvider>
			<Probe />
		</ThemeProvider>,
	);
}

describe("System theme", () => {
	it("follows the device live, without a restart or a save", async () => {
		await mount();
		expect(theme?.theme).toBe("light");
		setDeviceDark(true);
		expect(theme?.theme).toBe("dark");
		expect(document.documentElement.classList.contains("dark")).toBe(true);
		setDeviceDark(false);
		expect(theme?.theme).toBe("light");
		expect(state.save).not.toHaveBeenCalled();
	});

	it("keeps the stored theme as the manual pick", async () => {
		await mount();
		expect(theme?.storedTheme).toBe("sepia");
	});

	it("is left by an explicit pick, which then wins over the device", async () => {
		await mount();
		act(() => theme?.setTheme("high-contrast"));
		expect(state.save).toHaveBeenCalledWith({ readerTheme: "high-contrast", themeMode: "manual" });
	});

	it("is left by picking the stored theme again", async () => {
		await mount();
		act(() => theme?.setTheme("sepia"));
		expect(state.save).toHaveBeenCalledWith({ themeMode: "manual" });
	});

	it("is not in effect while the mode is manual, today's behaviour", async () => {
		state.settings = { ...state.settings, themeMode: "manual" };
		await mount();
		setDeviceDark(true);
		expect(theme?.theme).toBe("sepia");
	});

	it("gives way to e-ink mode", async () => {
		state.settings = { ...state.settings, einkMode: true };
		await mount();
		setDeviceDark(true);
		expect(theme?.theme).toBe("light");
	});
});
