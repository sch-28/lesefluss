import type React from "react";
import { act, Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const HOUR = 3_600_000;
const mutate = vi.fn();
const setTelemetryEnabled = vi.hoisted(() => vi.fn());
const state: {
	settings: Record<string, unknown>;
	saving: { isPending: boolean; variables?: { speedWindow?: string } };
	model: unknown;
	books: unknown[];
	plans: unknown[];
	highlightCounts: Map<string, number> | undefined;
	backupJob: unknown;
} = {
	settings: {},
	saving: { isPending: false },
	model: undefined,
	books: [],
	plans: [],
	highlightCounts: undefined,
	backupJob: { status: "idle" },
};

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: unknown) => ({ options }),
	useNavigate: () => vi.fn(),
	Link: ({ to, children, ...props }: { to: string; children: React.ReactNode }) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@/components/app-shell/tab-header", () => ({
	TabHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@/components/ble-indicator", () => ({ default: () => null }));
vi.mock("@/contexts/ble-context", () => ({
	useBLE: () => ({ connectionState: 0, connectedDevice: null }),
}));
vi.mock("@/contexts/sync-context", () => ({
	useSyncContext: () => ({ isLoggedIn: false, userEmail: null }),
}));
const themeState = vi.hoisted(() => ({
	theme: "dark",
	themeLabel: "Dark",
	customThemes: [],
	systemThemes: [],
	activeSide: "dark",
	themeLight: "light",
	themeDark: "dark",
	appearanceMode: "dark",
	isEinkMode: false,
	customTheme: null as unknown,
	setTheme: vi.fn(),
	setAppearanceMode: vi.fn(),
	resetTheme: vi.fn(),
}));
const APPEARANCE_MODE_LABELS = vi.hoisted(() => ({
	light: "Light",
	dark: "Dark",
	system: "System",
	scheduled: "Scheduled",
}));
vi.mock("@/contexts/theme-context", () => ({
	useTheme: () => ({ ...themeState, selectedTheme: themeState.theme }),
	focalLetterColorFor: () => "#ff0000",
	APPEARANCE_MODE_LABELS,
}));
vi.mock("../../../contexts/theme-context", () => ({
	useTheme: () => ({ ...themeState, selectedTheme: themeState.theme }),
	focalLetterColorFor: () => "#ff0000",
	APPEARANCE_MODE_LABELS,
}));
const updateSetting = vi.fn();
vi.mock("@/hooks/use-auto-save-settings", () => ({
	useAutoSaveSettings: () => ({ settings: state.settings, updateSetting, isPending: false }),
}));
vi.mock("../../../hooks/use-auto-save-settings", () => ({
	useAutoSaveSettings: () => ({
		settings: state.settings,
		updateSetting,
		replaceAll: vi.fn(),
		isPending: false,
	}),
}));
vi.mock("@/services/tts", () => ({
	HAS_SYSTEM_VOICE_SETTINGS: false,
	get IS_READ_ALOUD_SUPPORTED() {
		return platform.readAloud;
	},
	ttsEngine: {},
}));
vi.mock("@/services/tts/use-voices", () => ({ useTtsVoices: () => ({ data: platform.voices }) }));
vi.mock("@/components/read-aloud/voice-sheet", () => ({ VoiceSheet: () => null }));
vi.mock("@/hooks/use-appearance-settings", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useAppearanceSettings: () => ({ paginationStyle: "scroll", font: { label: "Literata" } }),
}));
vi.mock("@/services/telemetry", () => ({
	getDeviceDiagnostics: () => Promise.resolve(null),
	isTelemetryEnabled: () => false,
	setTelemetryEnabled,
}));
vi.mock("@/hooks/use-continue-reading", () => ({
	useContinueReading: () => (state.books[0] ? { book: state.books[0], open: vi.fn() } : null),
}));
vi.mock("@/pages/library/reading-goal/goal-sheet-for", () => ({
	GoalSheetFor: ({ book }: { book: { title: string } }) => (
		<div data-testid="goal-sheet">{book.title}</div>
	),
	GoalEditSheet: () => null,
}));
const platform = vi.hoisted(() => ({
	web: false,
	desktop: false,
	readAloud: false,
	voices: [] as { id: string }[],
	installGuide: null as "safari" | null,
}));
vi.mock("@/utils/platform", () => ({
	get IS_WEB() {
		return platform.web;
	},
	get IS_DESKTOP() {
		return platform.desktop;
	},
	get IS_BROWSER() {
		return platform.web && !platform.desktop;
	},
	installGuideKind: () => platform.installGuide,
}));
const noisy = vi.hoisted(() => ({ unplug: () => {} }));
vi.mock("@/services/noisy-audio", () => ({
	subscribeNoisyAudio: (handler: () => void) => {
		noisy.unplug = handler;
		return () => {};
	},
}));
vi.mock("@/services/backup", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useBackupJob: () => state.backupJob,
}));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: state.settings, isPending: false }),
		useSaveSettings: () => ({ mutate, ...state.saving }),
		useCustomThemeMutations: () => ({ add: {}, update: {}, setDeleted: {} }),
		useStatsSpeedModel: () => ({ data: state.model }),
		useBooks: () => ({ data: { books: state.books, covers: new Map() } }),
		useActiveGoalPlans: () => ({ data: state.plans }),
		useBook: () => ({ data: undefined }),
		useLastReadBookId: () => ({ data: null, isPending: false }),
		useSeriesList: () => ({ data: [] }),
		useHighlightCounts: () => ({ data: state.highlightCounts }),
		useLookupSources: () => [],
		useSavedMixes: () => ({ data: [], isSuccess: true }),
		useSavedMixMutations: () => ({ add: {}, rename: {}, setDeleted: {} }),
	},
}));

const settingsRoot = (await import("../../../routes/tabs/settings/index")).Route as unknown as Page;
const speedPage = (await import("../../../routes/tabs/settings/speed")).Route as unknown as Page;
const goalsPage = (await import("../../../routes/tabs/settings/goals")).Route as unknown as Page;
const diagnosticsPage = (await import("../../../routes/tabs/settings/diagnostics"))
	.Route as unknown as Page;
const listenPage = (await import("../../../routes/tabs/settings/read-aloud"))
	.Route as unknown as Page;
const exportPage = (await import("../../../routes/tabs/settings/export")).Route as unknown as Page;
const { SIDEBAR_QUERY } = await import("../../../hooks/use-media-query");
const { toast } = await import("@/components/toast");
const { sidebarShowsCounts } = await import("../../../components/app-shell/sidebar-prefs");
const generalPage = (await import("../../../routes/tabs/settings/general"))
	.Route as unknown as Page;
const appearancePage = (await import("../../../routes/tabs/settings/appearance"))
	.Route as unknown as Page;
const ambientPage = (await import("../../../routes/tabs/settings/ambient-sound"))
	.Route as unknown as Page;
const { default: RsvpSettingsForm } = await import("../rsvp-settings-form");
// Loaded at collection: a code-split page loaded inside a test can outlast its timeout under load (LESE-336).
await Promise.all(
	[
		settingsRoot,
		speedPage,
		goalsPage,
		diagnosticsPage,
		listenPage,
		exportPage,
		generalPage,
		appearancePage,
		ambientPage,
	].map((route) => route.options.component.preload?.()),
);

const book = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	title: `Book ${id}`,
	author: null,
	seriesId: null,
	wordCount: 90_000,
	wordPosition: 9_000,
	finishedAt: null,
	...over,
});

type Page = { options: { component: React.ComponentType & { preload?: () => Promise<void> } } };

/** Route files are code-split, so the component is lazy: load it before rendering. */
async function renderPage(route: Page) {
	const Component = route.options.component;
	await act(async () => {
		await Component.preload?.();
	});
	return render(
		<Suspense fallback={null}>
			<Component />
		</Suspense>,
	);
}

let view: Rendered | undefined;
beforeEach(() => {
	mutate.mockClear();
	state.settings = {
		speedWindow: "30d",
		wpm: 300,
		delayComma: 2,
		delayPeriod: 3,
		focalLetterColor: "#FF0000",
		accelStart: 2,
		accelRate: 0.1,
		xOffset: 30,
		wordOffset: 5,
	};
	state.saving = { isPending: false };
	state.model = undefined;
	state.books = [];
	state.plans = [];
	state.highlightCounts = undefined;
	state.backupJob = { status: "idle" };
	platform.web = false;
	platform.desktop = false;
	platform.readAloud = false;
	platform.voices = [];
	platform.installGuide = null;
	Object.assign(themeState, {
		theme: "dark",
		themeLabel: "Dark",
		customThemes: [],
		systemThemes: [],
		activeSide: "dark",
		themeLight: "light",
		themeDark: "dark",
		appearanceMode: "dark",
		isEinkMode: false,
		customTheme: null,
	});
	themeState.setTheme.mockClear();
	themeState.setAppearanceMode.mockClear();
	themeState.resetTheme.mockClear();
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const link = (href: string) =>
	view?.container.querySelector<HTMLAnchorElement>(`a[href="${href}"]`) ?? null;

describe("Settings root", () => {
	it("opens the speed window and diagnostics from rows with an icon, like every other setting", async () => {
		view = await renderPage(settingsRoot);
		const speed = link("/tabs/settings/speed");
		expect(speed?.textContent).toContain("Speed & estimates");
		expect(speed?.textContent).toContain("Speed from the last 30 days");
		expect(speed?.querySelector("svg")).not.toBeNull();
		const diagnostics = link("/tabs/settings/diagnostics");
		expect(diagnostics?.textContent).toContain("Anonymous diagnostics");
		expect(diagnostics?.textContent).toContain("Off");
		expect(diagnostics?.querySelector("svg")).not.toBeNull();
		expect(view.container.querySelector("[role=switch]")).toBeNull();
		expect(view.container.querySelector("[data-testid=speed-window-select]")).toBeNull();
		expect(view.container.querySelector("#on-the-web")).toBeNull();
	});

	it("on the web, shows the On the web card and says diagnostics send nothing", async () => {
		platform.web = true;
		view = await renderPage(settingsRoot);
		const diagnostics = link("/tabs/settings/diagnostics");
		expect(diagnostics?.textContent).toContain("Nothing is sent from the web app");
		const card = view.container.querySelector("#on-the-web");
		expect(card?.textContent).toContain("These need the Android app");
	});

	it("in the desktop app, offers the diagnostics switch where Android does, off", async () => {
		platform.web = true;
		platform.desktop = true;
		view = await renderPage(settingsRoot);
		const diagnostics = link("/tabs/settings/diagnostics");
		expect(diagnostics?.textContent).toContain("Anonymous diagnostics");
		expect(diagnostics?.textContent).toContain("Off");
	});

	it("on the web, shows which build it is in About and promises no reminders", async () => {
		platform.web = true;
		view = await renderPage(settingsRoot);
		expect(view.container.querySelector("[data-testid=app-version]")?.textContent).toMatch(
			/^Web app, updated \d{4}-\d{2}-\d{2}$/,
		);
		const goals = link("/tabs/settings/goals");
		expect(goals?.textContent).toContain("Daily goals");
		expect(goals?.textContent).not.toContain("Reminders");
	});

	it("offers Add to Home Screen only where the guide applies, an iOS browser tab", async () => {
		platform.web = true;
		view = await renderPage(settingsRoot);
		expect(link("/install")).toBeNull();
		view.unmount();
		platform.installGuide = "safari";
		view = await renderPage(settingsRoot);
		expect(link("/install")?.textContent).toContain("Add to Home Screen");
	});

	it("in the desktop app, leaves out the web card and says when this computer has no voices", async () => {
		Object.assign(platform, { web: true, desktop: true, readAloud: true });
		view = await renderPage(settingsRoot);
		expect(view.container.querySelector("#on-the-web")).toBeNull();
		expect(link("/tabs/settings/device")).toBeNull();
		expect(link("/tabs/settings/read-aloud")?.textContent).toContain(
			"Not available on this computer",
		);
	});

	it("in the desktop app with voices, shows the Listen pace", async () => {
		Object.assign(platform, { web: true, desktop: true, readAloud: true, voices: [{ id: "v1" }] });
		view = await renderPage(settingsRoot);
		expect(link("/tabs/settings/read-aloud")?.textContent).toContain("wpm");
	});

	it("lists Ambient sound right after Listen", async () => {
		platform.readAloud = true;
		view = await renderPage(settingsRoot);
		const pages = [...view.container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
		expect(pages[pages.indexOf("/tabs/settings/read-aloud") + 1]).toBe(
			"/tabs/settings/ambient-sound",
		);
	});

	it("names the ambient mix, or says it is stopped or empty", async () => {
		const shown = async (settings: object) => {
			Object.assign(state.settings, settings);
			view?.unmount();
			view = await renderPage(settingsRoot);
			return link("/tabs/settings/ambient-sound")?.textContent;
		};
		expect(await shown({})).toBe("Ambient soundNo sounds chosen");
		expect(await shown({ ambienceOn: true })).toBe("Ambient soundNo sounds chosen");
		const ambienceMix = '{"master":0.5,"layers":{"rain":0.5,"cafe":0.3}}';
		expect(await shown({ ambienceMix })).toBe("Ambient soundRain · Café");
		expect(await shown({ ambienceOn: false })).toBe("Ambient soundStopped");
	});

	it("stops the mix on the Ambient sound page when headphones are unplugged (LESE-438.4)", async () => {
		const ambienceMix = '{"master":0.5,"layers":{"rain":0.5}}';
		Object.assign(state.settings, { ambienceMix, ambienceOn: true });
		view = await renderPage(ambientPage);
		await act(async () => noisy.unplug());
		expect(updateSetting).toHaveBeenCalledWith("ambienceOn", false);
	});

	it("shows the Listen pace, not the desktop note, outside the desktop app", async () => {
		platform.readAloud = true;
		view = await renderPage(settingsRoot);
		expect(link("/tabs/settings/read-aloud")?.textContent).toContain("wpm");
	});
});

describe("Appearance page", () => {
	it("opens from the Settings root, which names the mode and the theme", async () => {
		Object.assign(themeState, {
			theme: "polar-night",
			themeLabel: "Polar Night",
			appearanceMode: "system",
		});
		view = await renderPage(settingsRoot);
		expect(link("/tabs/settings/appearance")?.textContent).toContain(
			"System mode · Polar Night theme",
		);
		view.unmount();
		Object.assign(themeState, { themeLabel: "My theme" });
		view = await renderPage(settingsRoot);
		expect(link("/tabs/settings/appearance")?.textContent).toContain("System mode · My theme");
		expect(link("/tabs/settings/appearance")?.textContent).not.toContain("theme theme");
	});

	it("shows one picker per side, each marking its chosen theme once; a tap on the showing side picks it", async () => {
		const success = vi.spyOn(toast, "success");
		Object.assign(themeState, { theme: "terminal", themeDark: "terminal", themeLight: "ivory" });
		view = await renderPage(appearancePage);
		const side = (s: string) =>
			view?.container.querySelector<HTMLElement>(`[data-testid=appearance-side-${s}]`);
		const cardsOf = (s: string) => [
			...(side(s)?.querySelectorAll<HTMLElement>("[data-theme-card]") ?? []),
		];
		expect(cardsOf("light").map((c) => c.dataset.themeCard)).toEqual([
			"light",
			"ivory",
			"solarized-light",
			"polar-day",
			"sepia",
		]);
		expect(cardsOf("dark").map((c) => c.dataset.themeCard)).toEqual([
			"dark",
			"polar-night",
			"solarized-dark",
			"terminal",
			"high-contrast",
		]);
		const pressed = (s: string) =>
			cardsOf(s)
				.filter((c) => c.getAttribute("aria-pressed") === "true")
				.map((c) => c.dataset.themeCard);
		expect(pressed("light")).toEqual(["ivory"]);
		expect(pressed("dark")).toEqual(["terminal"]);
		expect(view.container.querySelector("[data-testid^=theme-filter]")).toBeNull();
		expect(side("dark")?.textContent).toContain("Showing now");
		expect(side("light")?.textContent).not.toContain("Showing now");
		await click(side("dark")?.querySelector("[data-theme-card=polar-night]") as HTMLElement);
		expect(themeState.setTheme).toHaveBeenCalledWith("polar-night", undefined);
		expect(success).not.toHaveBeenCalled();
		success.mockRestore();
	});

	it("says what a pick on the side not showing did, and offers to switch to it", async () => {
		const success = vi.spyOn(toast, "success");
		view = await renderPage(appearancePage);
		const light = view.container.querySelector<HTMLElement>("[data-testid=appearance-side-light]");
		expect(light?.textContent).toContain("Shows when Mode is Light.");
		await click(light?.querySelector("[data-theme-card=polar-day]") as HTMLElement);
		expect(themeState.setTheme).toHaveBeenCalledWith("polar-day", undefined);
		expect(success).toHaveBeenCalledTimes(1);
		const [message, opts] = success.mock.calls[0];
		expect(message).toBe("Light theme: Polar Day. Shows when Mode is Light.");
		expect(opts?.action?.label).toBe("Switch to Light");
		opts?.action?.onClick();
		expect(themeState.setAppearanceMode).toHaveBeenCalledWith("light");
		success.mockRestore();
	});

	it("lists custom themes on their side, with New theme per side and Import always there", async () => {
		const dusk = {
			id: "custom:dusk",
			name: "Dusk",
			mode: "dark",
			colors: {
				background: "#101418",
				foreground: "#e6e1d8",
				surface: "#1a2026",
				accent: "#7fb0d8",
			},
		};
		Object.assign(themeState, { customThemes: [dusk], themeDark: dusk.id });
		view = await renderPage(appearancePage);
		const dark = view.container.querySelector<HTMLElement>("[data-testid=appearance-side-dark]");
		const light = view.container.querySelector<HTMLElement>("[data-testid=appearance-side-light]");
		const card = dark?.querySelector<HTMLElement>("[data-custom-theme-card='custom:dusk'] button");
		expect(card?.getAttribute("aria-pressed")).toBe("true");
		// The section heading names the side; the card repeats only a warning.
		expect(card?.textContent).toBe("Call me Ishmael. Some years ago…Dusk");
		expect(light?.querySelector("[data-custom-theme-card]")).toBeNull();
		expect(dark?.querySelector("[data-testid=new-theme-card-dark]")).not.toBeNull();
		expect(light?.querySelector("[data-testid=new-theme-card-light]")).not.toBeNull();
		expect(view.text()).toContain("Import theme");
		expect(view.container.querySelector("[data-testid=theme-import-file]")).not.toBeNull();
		await click(card as HTMLElement);
		expect(themeState.setTheme).toHaveBeenCalledWith(dusk.id, undefined);
	});

	it("offers Material You on each side where the device has its colours, after the built-in themes", async () => {
		const materialYou = (mode: "light" | "dark") => ({
			id: `material-you-${mode}`,
			name: "Material You",
			mode,
			colors: {
				background: mode === "light" ? "#fefbff" : "#1a1b20",
				foreground: mode === "light" ? "#1a1b20" : "#e2e2e9",
				surface: mode === "light" ? "#f1f0f7" : "#2f3036",
				accent: mode === "light" ? "#475d92" : "#b0c6ff",
			},
		});
		Object.assign(themeState, {
			systemThemes: [materialYou("light"), materialYou("dark")],
			themeDark: "material-you-dark",
		});
		view = await renderPage(appearancePage);
		const dark = view.container.querySelector<HTMLElement>("[data-testid=appearance-side-dark]");
		const light = view.container.querySelector<HTMLElement>("[data-testid=appearance-side-light]");
		const darkCards = [...(dark?.querySelectorAll<HTMLElement>("[data-theme-card]") ?? [])];
		expect(darkCards.at(-1)?.dataset.themeCard).toBe("material-you-dark");
		expect(darkCards.at(-1)?.getAttribute("aria-pressed")).toBe("true");
		const lightCard = light?.querySelector<HTMLElement>("[data-theme-card='material-you-light']");
		expect(lightCard?.getAttribute("aria-label")).toBe(
			"Material You, light theme, colours from your device",
		);
		expect(lightCard?.getAttribute("aria-pressed")).toBe("false");
		await click(lightCard as HTMLElement);
		expect(themeState.setTheme).toHaveBeenCalledWith("material-you-light", undefined);
	});

	it("offers no Material You where the device gives no colours", async () => {
		view = await renderPage(appearancePage);
		expect(view.container.querySelector("[data-theme-card^='material-you']")).toBeNull();
	});

	it("sets the mode from the segmented control", async () => {
		view = await renderPage(appearancePage);
		const system = [...view.container.querySelectorAll<HTMLElement>("[role=radio], button")].find(
			(b) => b.textContent === "System",
		);
		if (!system) throw new Error("no System option");
		await click(system);
		expect(themeState.setAppearanceMode).toHaveBeenCalledWith("system");
	});

	it("draws Reset like the other rows, in the default colours only under a hard-to-read theme", async () => {
		const resetButton = () =>
			[...(view?.container.querySelectorAll<HTMLElement>("button") ?? [])].find((b) =>
				b.textContent?.includes("Reset theme to default"),
			);
		view = await renderPage(settingsRoot);
		expect(link("/tabs/settings/appearance")?.closest(".theme-safe")).toBeNull();
		view.unmount();
		view = await renderPage(appearancePage);
		expect(resetButton()?.closest(".theme-safe")).toBeNull();
		await click(resetButton() as HTMLElement);
		expect(themeState.resetTheme).toHaveBeenCalledTimes(1);
		view.unmount();

		const faint = {
			id: "custom:faint",
			name: "Faint",
			mode: "dark",
			colors: {
				background: "#101010",
				foreground: "#202020",
				surface: "#181818",
				accent: "#303030",
			},
		};
		Object.assign(themeState, { customThemes: [faint], themeDark: faint.id, customTheme: faint });
		view = await renderPage(appearancePage);
		expect(resetButton()?.closest(".theme-safe")).not.toBeNull();
		view.unmount();
		view = await renderPage(settingsRoot);
		expect(link("/tabs/settings/appearance")?.closest(".theme-safe")).not.toBeNull();
	});

	it("disables the mode and the themes on e-ink, as before", async () => {
		Object.assign(themeState, { isEinkMode: true, theme: "light" });
		view = await renderPage(appearancePage);
		const cards = [...view.container.querySelectorAll<HTMLButtonElement>("[data-theme-card]")];
		expect(cards.length).toBeGreaterThan(0);
		expect(cards.every((c) => c.disabled)).toBe(true);
		expect(view.container.textContent).toContain("E-ink display is on");
	});
});

describe("General page's sidebar counts (LESE-369)", () => {
	const switchFor = () =>
		view?.container.querySelector<HTMLElement>("#sidebar-show-counts") ?? null;
	const withWidth = (isWide: boolean) =>
		vi.spyOn(window, "matchMedia").mockImplementation(
			(query: string) =>
				({
					matches: query === SIDEBAR_QUERY ? isWide : false,
					addEventListener: () => {},
					removeEventListener: () => {},
				}) as unknown as MediaQueryList,
		);

	it("is on by default where the sidebar shows, and turning it off lasts", async () => {
		localStorage.removeItem("sidebar-show-counts");
		const spy = withWidth(true);
		view = await renderPage(generalPage);
		expect(view.text()).toContain("Show counts in sidebar");
		expect(switchFor()?.getAttribute("aria-checked")).toBe("true");
		await click(switchFor() as HTMLElement);
		expect(switchFor()?.getAttribute("aria-checked")).toBe("false");
		expect(sidebarShowsCounts()).toBe(false);
		localStorage.removeItem("sidebar-show-counts");
		spy.mockRestore();
	});

	it("is not offered where there is no sidebar", async () => {
		const spy = withWidth(false);
		view = await renderPage(generalPage);
		expect(view.text()).not.toContain("Show counts in sidebar");
		spy.mockRestore();
	});
});

describe("Diagnostics page", () => {
	it("starts off, says so and what a report holds, and turns on only from the switch", async () => {
		view = await renderPage(diagnosticsPage);
		const toggle = view.container.querySelector<HTMLElement>("[role=switch]");
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		expect(view.text()).toContain("Off unless you turn it on.");
		expect(view.text()).toContain("Never your account, books or notes.");
		expect(setTelemetryEnabled).not.toHaveBeenCalled();
		await click(toggle as HTMLElement);
		expect(setTelemetryEnabled).toHaveBeenCalledWith(true);
	});

	it("offers the switch in the desktop app, off, and none in a browser", async () => {
		platform.web = true;
		platform.desktop = true;
		view = await renderPage(diagnosticsPage);
		expect(view.container.querySelector("[role=switch]")?.getAttribute("aria-checked")).toBe(
			"false",
		);
		expect(view.text()).not.toContain("WebView");
		expect(view.text()).toContain("Chromium version");
		view.unmount();
		platform.desktop = false;
		view = await renderPage(diagnosticsPage);
		expect(view.container.querySelector("[role=switch]")).toBeNull();
		expect(view.text()).toContain("The web app sends no diagnostics.");
	});
});

describe("Speed & estimates page", () => {
	it("saves the window the reader taps and leaves the current one alone", async () => {
		view = await renderPage(speedPage);
		const radios = [...view.container.querySelectorAll<HTMLElement>("[role=radio]")];
		expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
		await click(radios[1] as HTMLElement);
		expect(mutate).not.toHaveBeenCalled();
		await click(radios[2] as HTMLElement);
		expect(mutate).toHaveBeenCalledWith({ speedWindow: "all" });
	});

	it("checks the tapped window while its save is still on the way", async () => {
		state.saving = { isPending: true, variables: { speedWindow: "all" } };
		view = await renderPage(speedPage);
		const checked = view.container.querySelector("[role=radio][aria-checked=true]");
		expect(checked?.id).toBe("speed-window-all");
	});

	it("previews the speed and the current book's time left with the window", async () => {
		state.model = {
			window: "30d",
			reading: { wpm: 300, source: "measured", activeMs: 5 * HOUR },
			rsvp: null,
			pace: { wpm: 300, source: "measured" },
			books: {},
		};
		state.books = [book("a")];
		view = await renderPage(speedPage);
		const preview = view.container.querySelector("[data-testid=speed-preview]");
		expect(preview?.textContent).toContain("300 wpm");
		// 81,000 words left at 300 wpm.
		expect(preview?.textContent).toContain("Book a4h 30m left");
		expect(preview?.textContent).toContain("5h of reading");
	});

	it("offers the speed test as a button, as the RSVP page does", async () => {
		state.model = {
			window: "30d",
			reading: { wpm: 238, source: "default", activeMs: 0 },
			rsvp: null,
			pace: { wpm: 238, source: "default" },
			books: {},
		};
		view = await renderPage(speedPage);
		const preview = view.container.querySelector("[data-testid=speed-preview]");
		expect(preview?.textContent).toContain("Based on the average reader");
		expect(view.getButton("Test my speed")).toBeTruthy();
	});

	it("holds the preview's place while the speed loads", async () => {
		view = await renderPage(speedPage);
		expect(view.container.querySelector("[data-testid=reserved-card]")).not.toBeNull();
	});
});

describe("Goals page", () => {
	it("adds a goal for a book picked from the ones that can still take one", async () => {
		state.books = [
			book("a"),
			book("b", { wordPosition: 90_000, finishedAt: 1 }),
			book("c"),
			book("d", { wordCount: 0 }),
		];
		state.plans = [{ goal: { id: "g1", bookId: "c" }, plan: { kind: "plan", isComplete: true } }];
		view = await renderPage(goalsPage);
		await click(view.container.querySelector("[data-testid=add-goal]") as HTMLElement);
		const candidates = [...document.querySelectorAll("[data-testid=goal-candidate]")];
		const visibleText = (row: Element) =>
			[...row.children].filter((el) => !el.hasAttribute("aria-hidden")).map((el) => el.textContent);
		expect(candidates.map(visibleText)).toEqual([["Book a"]]);
		expect(
			candidates[0]?.firstElementChild?.querySelector("[data-testid=tinted-cover], img"),
		).not.toBeNull();
		expect(candidates[0]?.lastElementChild?.classList).toContain("lucide-chevron-right");
		await click(candidates[0] as HTMLElement);
		expect(view.container.querySelector("[data-testid=goal-sheet]")?.textContent).toBe("Book a");
	});

	it("disables Add goal and says why once every book being read has a goal", async () => {
		state.books = [book("a"), book("b", { wordPosition: 90_000, finishedAt: 1 })];
		state.plans = [{ goal: { id: "g1", bookId: "a" }, plan: { kind: "plan", isComplete: true } }];
		view = await renderPage(goalsPage);
		const add = view.container.querySelector<HTMLButtonElement>("[data-testid=add-goal]");
		expect(add?.disabled).toBe(true);
		expect(view.container.querySelector("[data-testid=add-goal-none-left]")?.textContent).toContain(
			"No unfinished book is left without a goal",
		);
	});

	it("with an empty library, says a goal needs a book first", async () => {
		state.books = [];
		state.plans = [];
		view = await renderPage(goalsPage);
		expect(view.container.querySelector("[data-testid=add-goal-none-left]")?.textContent).toBe(
			"Goals are set per book. Add a book to your library to set one.",
		);
	});

	it("shows each goal's progress today", async () => {
		const plan = (over: Record<string, unknown>) => ({
			kind: "plan",
			isComplete: false,
			dailyMinutes: null,
			dailyTarget: { words: 900, percent: 1, minutes: 30 },
			progressToday: { words: 0, percent: 0, minutes: 0 },
			isTodayMet: false,
			...over,
		});
		const goal = (id: string) => ({
			id,
			bookId: id,
			mode: "pace",
			dailyPercent: 1,
			targetDate: "2026-12-01",
			reminderTime: null,
		});
		state.plans = [
			{
				goal: goal("g1"),
				plan: plan({ progressToday: { words: 570, percent: 0.6, minutes: 19.4 } }),
			},
			{ goal: goal("g2"), plan: plan({ dailyMinutes: 20, isTodayMet: true }) },
		];
		view = await renderPage(goalsPage);
		const today = [...view.container.querySelectorAll("[data-testid=goal-row-today]")];
		expect(today.map((t) => t.textContent)).toEqual(["Today 19 of 30 min", "Today 20 of 20 min"]);
	});

	it("offers Add goal with no goal set yet", async () => {
		view = await renderPage(goalsPage);
		expect(view.text()).toContain("No active goals");
		const empty = view.container.querySelector("[data-empty-state=page]");
		expect(empty?.querySelector("[data-testid=add-goal]")).not.toBeNull();
	});
});

describe("Export page", () => {
	const button = (label: string) =>
		[...(view?.container.querySelectorAll("button") ?? [])].find((b) =>
			b.textContent?.includes(label),
		);
	const exportButton = () => button("Export highlights");

	it("keeps the full backup on top and shows the highlights empty state inline", async () => {
		state.highlightCounts = new Map();
		state.books = [book("a"), book("b")];
		view = await renderPage(exportPage);
		const backup = view.container.querySelector("[data-testid=full-backup]");
		expect(backup?.textContent).toContain("2 books");
		expect(button("Export full backup")?.disabled).toBe(false);
		const restore = view.container.querySelector("[data-testid=restore-backup]");
		expect(restore?.textContent).toContain("Nothing in your library is removed");
		expect(button("Choose backup file")?.disabled).toBe(false);
		const empty = view.container.querySelector("[data-testid=export-empty]");
		expect(empty?.textContent).toContain("Open library");
		expect(empty?.getAttribute("data-empty-state")).toBe("inline");
		expect(view.container.querySelector("#export-scope")).toBeNull();
		expect(exportButton()).toBeUndefined();
	});

	it("names the books whose file the finished backup left out (LESE-264.7 ac-3)", async () => {
		state.highlightCounts = new Map();
		state.backupJob = {
			status: "done",
			fileName: "lesefluss-backup-2026-11-27.zip",
			bytes: 2048,
			leftOut: [
				{ title: "One Piece 01", reason: "streamed", count: 2 },
				{ title: "Scan 2019", reason: "too_large", count: 1 },
			],
		};
		view = await renderPage(exportPage);
		const block = view.container.querySelector("[data-testid=backup-left-out]");
		expect(block?.querySelector("p")?.textContent).toBe("3 files not included:");
		expect([...(block?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual([
			"One Piece 01 (2 copies) · streamed from your storage",
			"Scan 2019 · too large for a backup",
		]);

		view.unmount();
		state.backupJob = { ...(state.backupJob as object), leftOut: [] };
		view = await renderPage(exportPage);
		expect(view.container.querySelector("[data-testid=backup-done]")).not.toBeNull();
		expect(view.container.querySelector("[data-testid=backup-left-out]")).toBeNull();
	});

	it("holds Export until the counts load", async () => {
		view = await renderPage(exportPage);
		expect(exportButton()?.disabled).toBe(true);
		view.unmount();
		state.highlightCounts = new Map([["a", 2]]);
		view = await renderPage(exportPage);
		expect(exportButton()?.disabled).toBe(false);
	});
});

describe("Focal letter color", () => {
	it("names the picked color in words, not as a hex code", async () => {
		view = await render(<RsvpSettingsForm />);
		expect(view.container.textContent).toContain("Red");
		expect(view.container.textContent).not.toContain("#FF0000");
		expect(
			view.container.querySelector('[aria-label="Set focal letter color to Blue"]'),
		).not.toBeNull();
	});
});

describe("Speed controls", () => {
	const speedRow = () => view?.container.querySelector("[data-testid=speed-row]") ?? null;

	it("sets the RSVP speed and the Listen speed with the same control", async () => {
		state.settings = { ...state.settings, wpm: 300, ttsWpm: 180 };
		view = await render(<RsvpSettingsForm />);
		const rsvp = speedRow();
		expect(rsvp?.querySelector("[data-testid=rsvp-wpm-value]")?.textContent).toBe("300");
		const rsvpButtons = [...(rsvp?.querySelectorAll("button") ?? [])].map((b) =>
			b.getAttribute("aria-label"),
		);
		view.unmount();

		view = await renderPage(listenPage);
		const listen = speedRow();
		expect(listen?.querySelector("[data-testid=rsvp-wpm-value]")?.textContent).toBe("180");
		expect(
			[...(listen?.querySelectorAll("button") ?? [])].map((b) => b.getAttribute("aria-label")),
		).toEqual(rsvpButtons);
		await click(listen?.querySelector("button:last-of-type") as HTMLElement);
		expect(updateSetting).toHaveBeenCalledWith("ttsWpm", 190);
	});

	it("steps the Listen pitch with the shared stepper", async () => {
		state.settings = { ...state.settings, ttsPitch: 1 };
		view = await renderPage(listenPage);
		expect(
			view.container.querySelector("[data-slot=stepper][aria-label=Pitch]")?.textContent,
		).toContain("1.0×");
		await click(view.getButton("Increase Pitch"));
		expect(updateSetting).toHaveBeenCalledWith("ttsPitch", 1.1);
	});
});
