import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";

const state = vi.hoisted(() => ({
	settings: {} as Record<string, unknown>,
	customThemes: [] as unknown[],
	save: vi.fn(),
	toasts: [] as {
		kind: string;
		message: string;
		action?: { label: string; onClick: () => void };
		themeSafe?: boolean;
		countdown?: boolean;
		duration?: number;
	}[],
}));
vi.mock("../../services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: state.settings }),
		useSaveSettings: () => ({ mutate: state.save }),
		useCustomThemes: () => ({ data: state.customThemes }),
	},
}));
vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
	registerPlugin: () => ({}),
	SystemBars: { setStyle: vi.fn() },
	SystemBarsStyle: { Dark: "DARK", Light: "LIGHT" },
}));
vi.mock("../../components/toast", () => {
	const record =
		(kind: string) =>
		(
			message: string,
			opts?: {
				action?: { label: string; onClick: () => void };
				themeSafe?: boolean;
				countdown?: boolean;
				duration?: number;
			},
		) =>
			state.toasts.push({ kind, message, ...opts });
	return {
		toast: {
			success: record("success"),
			warning: record("warning"),
			info: record("info"),
			error: record("error"),
			dismiss: vi.fn(),
		},
	};
});

const { ThemeProvider, useTheme } = await import("../theme-context");
const { KEEP_THEME_MS } = await import("../use-hard-to-read-guard");

let theme: ReturnType<typeof useTheme> | undefined;
function Probe() {
	theme = useTheme();
	return null;
}

function baseSettings(): Record<string, unknown> {
	return {
		readerTheme: "light",
		themeMode: "scheduled",
		themeScheduleFrom: "21:00",
		themeScheduleTo: "07:00",
		themeLight: "ivory",
		themeDark: "polar-night",
		themeManual: "light",
		themeKept: "",
		einkMode: false,
		appFontSize: 16,
	};
}

let view: Rendered | undefined;
beforeEach(() => {
	vi.useFakeTimers();
	state.settings = baseSettings();
	state.customThemes = [];
	state.toasts = [];
	vi.stubGlobal("matchMedia", () => ({
		matches: false,
		addEventListener: () => {},
		removeEventListener: () => {},
	}));
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.unstubAllGlobals();
	vi.useRealTimers();
	state.save.mockClear();
});

async function mount() {
	view = await render(
		<ThemeProvider>
			<Probe />
		</ThemeProvider>,
	);
}

async function rerender() {
	await view?.rerender(
		<ThemeProvider>
			<Probe />
		</ThemeProvider>,
	);
}

describe("Scheduled theme", () => {
	it("switches to dark when the evening time passes and back in the morning, across midnight", async () => {
		vi.setSystemTime(new Date(2026, 11, 13, 20, 59, 30));
		await mount();
		expect(theme?.activeSide).toBe("light");
		act(() => vi.advanceTimersByTime(31_000));
		expect(theme?.activeSide).toBe("dark");
		expect(theme?.theme).toBe("polar-night");
		act(() => vi.advanceTimersByTime(4 * 3_600_000));
		expect(theme?.activeSide).toBe("dark");
		act(() => vi.advanceTimersByTime(6 * 3_600_000 + 30_000));
		expect(theme?.activeSide).toBe("light");
		expect(theme?.theme).toBe("ivory");
		expect(state.save).not.toHaveBeenCalled();
	});

	it("shows the right side at once when the app comes back after the set time passed", async () => {
		vi.setSystemTime(new Date(2026, 11, 13, 20, 0));
		await mount();
		expect(theme?.activeSide).toBe("light");
		const setVisibility = (state: DocumentVisibilityState) =>
			act(() => {
				Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
				document.dispatchEvent(new Event("visibilitychange"));
			});
		setVisibility("hidden");
		vi.setSystemTime(new Date(2026, 11, 13, 23, 0));
		setVisibility("visible");
		expect(theme?.activeSide).toBe("dark");
	});

	it("saves set times and the mode on this device only", async () => {
		vi.setSystemTime(new Date(2026, 11, 13, 12, 0));
		state.settings = { ...state.settings, themeMode: "system" };
		await mount();
		act(() => theme?.setAppearanceMode("scheduled"));
		expect(state.save).toHaveBeenLastCalledWith({ themeMode: "scheduled" });
		act(() => theme?.setSchedule({ from: "22:15" }));
		expect(state.save).toHaveBeenLastCalledWith({ themeScheduleFrom: "22:15" });
	});
});

describe("Reset theme to default", () => {
	it("goes back to System with the default light and dark themes and leaves custom themes alone", async () => {
		vi.setSystemTime(new Date(2026, 11, 13, 12, 0));
		await mount();
		act(() => theme?.resetTheme());
		expect(state.save).toHaveBeenCalledWith({
			themeMode: "system",
			themeLight: "light",
			themeDark: "dark",
			readerTheme: "light",
		});
		expect(state.toasts.at(-1)?.kind).toBe("success");
	});

	it("offers Undo, which brings back the mode and both themes as they were", async () => {
		vi.setSystemTime(new Date(2026, 11, 13, 12, 0));
		await mount();
		act(() => theme?.resetTheme());
		const undo = state.toasts.at(-1)?.action;
		expect(undo?.label).toBe("Undo");
		act(() => undo?.onClick());
		expect(state.save).toHaveBeenLastCalledWith({
			themeMode: "scheduled",
			themeManual: "light",
			themeLight: "ivory",
			themeDark: "polar-night",
			readerTheme: "light",
		});
	});
});

describe("Keep this theme?", () => {
	const murky = {
		id: "custom:murky",
		name: "Murky",
		mode: "light",
		colors: { background: "#808080", foreground: "#8a8a8a", surface: "#7a7a7a", accent: "#336699" },
	};

	beforeEach(() => {
		vi.setSystemTime(new Date(2026, 11, 13, 12, 0));
		state.customThemes = [murky];
	});

	async function pickMurky() {
		act(() => theme?.setTheme(murky.id));
		state.settings = { ...state.settings, themeLight: murky.id };
		await rerender();
	}

	it("asks when a hard-to-read theme is picked, and goes back to the last readable one after 15 s", async () => {
		await mount();
		await pickMurky();
		expect(state.toasts.at(-1)).toMatchObject({
			kind: "warning",
			themeSafe: true,
			countdown: true,
			duration: KEEP_THEME_MS,
		});
		expect(state.toasts.at(-1)?.message).toContain("Keep this theme?");
		state.save.mockClear();
		act(() => vi.advanceTimersByTime(15_000 - 1));
		expect(state.save).not.toHaveBeenCalled();
		act(() => vi.advanceTimersByTime(1));
		expect(state.save).toHaveBeenCalledWith({ themeLight: "ivory" });
	});

	it("goes back to the last readable theme when a second hard-to-read one is picked before the first is kept", async () => {
		const dim = { ...murky, id: "custom:dim", name: "Dim" };
		state.customThemes = [murky, dim];
		await mount();
		await pickMurky();
		act(() => theme?.setTheme(dim.id));
		state.settings = { ...state.settings, themeLight: dim.id };
		await rerender();
		state.save.mockClear();
		act(() => vi.advanceTimersByTime(15_000));
		expect(state.save).toHaveBeenCalledWith({ themeLight: "ivory" });
	});

	it("keeps the theme and stops asking once kept", async () => {
		await mount();
		await pickMurky();
		state.save.mockClear();
		act(() => state.toasts.at(-1)?.action?.onClick());
		expect(state.save).toHaveBeenCalledWith({ themeKept: murky.id });
		act(() => vi.advanceTimersByTime(KEEP_THEME_MS * 2));
		expect(state.save).toHaveBeenCalledTimes(1);
	});

	it("asks when a theme in use is edited into one that is hard to read", async () => {
		state.customThemes = [{ ...murky, colors: { ...murky.colors, foreground: "#000000" } }];
		state.settings = { ...state.settings, themeLight: murky.id };
		await mount();
		act(() => theme?.checkEditedTheme(murky.id));
		state.customThemes = [murky];
		await rerender();
		expect(state.toasts.at(-1)?.message).toContain("Keep this theme?");
	});

	it("never asks or reverts for a theme that came by sync or was on at start", async () => {
		await mount();
		state.settings = { ...state.settings, themeLight: murky.id };
		await rerender();
		view?.unmount();
		await mount();
		act(() => vi.advanceTimersByTime(KEEP_THEME_MS * 2));
		expect(state.toasts).toHaveLength(0);
		expect(state.save).not.toHaveBeenCalled();
	});

	it("does not ask under e-ink, where the theme does not show", async () => {
		state.settings = { ...state.settings, einkMode: true };
		await mount();
		await pickMurky();
		expect(state.toasts).toHaveLength(0);
	});
});
