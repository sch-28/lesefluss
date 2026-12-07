import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { Fullscreen } from "../use-fullscreen";

const platform = vi.hoisted(() => ({ name: "web" }));
vi.mock("@capacitor/core", () => ({
	Capacitor: {
		isNativePlatform: () => platform.name !== "web",
		getPlatform: () => platform.name,
	},
	registerPlugin: () => ({}),
}));

const db = vi.hoisted(() => ({
	settings: { readerFullscreen: false },
	save: (() => {}) as (patch: object) => void,
}));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: db.settings }),
		useSaveSettings: () => ({ mutate: db.save }),
	},
}));

let isFullscreenSupported: () => boolean;
let readerActionCommands: typeof import("../commands").readerActionCommands;
let useFullscreen: typeof import("../use-fullscreen").useFullscreen;

/** The platform is read once at import, so each one gets fresh modules. */
async function onPlatform(name: string) {
	platform.name = name;
	vi.resetModules();
	({ isFullscreenSupported, useFullscreen } = await import("../use-fullscreen"));
	({ readerActionCommands } = await import("../commands"));
}

function fullscreenInput() {
	return isFullscreenSupported() ? { isOn: false, toggle: vi.fn(), exit: vi.fn() } : null;
}

function commandIds() {
	return readerActionCommands({
		hasContent: true,
		readerMode: "standard",
		paginationStyle: "scroll",
		canChangeLayout: true,
		setPaginationStyle: vi.fn(),
		openSearch: vi.fn(),
		openAppearance: vi.fn(),
		openAnnotations: vi.fn(),
		stepFontSize: vi.fn(),
		readAloud: null,
		chapters: [],
		goToWord: vi.fn(),
		bookmarks: { isOnScreen: false, toggle: vi.fn(), goToNext: vi.fn(), list: [] },
		openBookDetails: vi.fn(),
		fullscreen: fullscreenInput(),
		openMini: null,
	}).map((c) => c.id);
}

describe("fullscreen availability", () => {
	beforeEach(async () => {
		Object.defineProperty(document, "fullscreenEnabled", { value: true, configurable: true });
		await onPlatform("web");
	});

	it("is offered in the web build, as the F command and in the palette", () => {
		expect(isFullscreenSupported()).toBe(true);
		expect(commandIds()).toContain("reader.fullscreen");
	});

	it("is offered in the Android app as hidden system bars, whatever the WebView's API says", async () => {
		Object.defineProperty(document, "fullscreenEnabled", { value: false, configurable: true });
		await onPlatform("android");
		expect(isFullscreenSupported()).toBe(true);
		expect(commandIds()).toContain("reader.fullscreen");
	});

	it("is not offered in the iOS app", async () => {
		await onPlatform("ios");
		expect(isFullscreenSupported()).toBe(false);
		expect(commandIds()).not.toContain("reader.fullscreen");
	});

	it("is not offered where the browser refuses fullscreen", () => {
		Object.defineProperty(document, "fullscreenEnabled", { value: false, configurable: true });
		expect(isFullscreenSupported()).toBe(false);
	});
});

let mounted: Rendered | null = null;

async function mountFullscreen(onExit: () => void) {
	const result = { current: null as unknown as Fullscreen };
	const Probe = () => {
		result.current = useFullscreen({ onExit });
		return null;
	};
	mounted = await render(createElement(Probe));
	return result;
}

describe("fullscreen in the Android app", () => {
	afterEach(() => {
		mounted?.unmount();
		mounted = null;
	});

	beforeEach(async () => {
		db.settings = { readerFullscreen: false };
		db.save = vi.fn();
		await onPlatform("android");
	});

	it("turning it on saves the choice for the next book", async () => {
		const onExit = vi.fn();
		const result = await mountFullscreen(onExit);
		expect(result.current.hidesHeader).toBe(false);
		act(() => result.current.toggle());
		expect(db.save).toHaveBeenCalledWith({ readerFullscreen: true });
		expect(onExit).not.toHaveBeenCalled();
	});

	it("leaving it saves off and runs the exit, as Esc does on the web", async () => {
		db.settings = { readerFullscreen: true };
		const onExit = vi.fn();
		const result = await mountFullscreen(onExit);
		expect(result.current.isFullscreen).toBe(true);
		expect(result.current.hidesHeader, "no band where the status bar was (LESE-373)").toBe(true);
		expect(result.current.revealsOnTap, "touch has no top edge to hover").toBe(true);
		act(() => result.current.exit());
		expect(db.save).toHaveBeenCalledWith({ readerFullscreen: false });
		expect(onExit).toHaveBeenCalledTimes(1);
	});

	it("exit while not fullscreen saves nothing", async () => {
		const result = await mountFullscreen(vi.fn());
		act(() => result.current.exit());
		expect(db.save).not.toHaveBeenCalled();
	});
});

describe("Android back in fullscreen (LESE-372)", () => {
	afterEach(() => {
		mounted?.unmount();
		mounted = null;
	});

	it("leaves fullscreen and saves it off, and only the next back leaves the book", async () => {
		db.settings = { readerFullscreen: true };
		db.save = vi.fn((patch: object) => Object.assign(db.settings, patch));
		await onPlatform("android");
		const { useReaderFullscreen } = await import("../../../reader/shell/fullscreen-frame");
		const { consumeBackPress } = await import("@lesefluss/ui/overlay-back");
		const pause = vi.fn();
		const Probe = () => {
			useReaderFullscreen({ rsvp: { handle: { current: { pause } } } } as never, null);
			return null;
		};
		mounted = await render(createElement(Probe));
		act(() => expect(consumeBackPress()).toBe(true));
		expect(db.save).toHaveBeenCalledWith({ readerFullscreen: false });
		expect(pause).toHaveBeenCalledTimes(1);
		await mounted.rerender(createElement(Probe));
		expect(consumeBackPress()).toBe(false);
	});
});

/** The reader's fullscreen header, with bar cues standing in for the view's taps. */
async function mountHeader() {
	const { FullscreenFrame, useReaderFullscreen } = await import(
		"../../../reader/shell/fullscreen-frame"
	);
	const { barCues } = await import("../../../reader/shell/bar-cues");
	const cues = barCues();
	const screen = { current: null as ReturnType<typeof useReaderFullscreen> };
	const Probe = () => {
		screen.current = useReaderFullscreen({ rsvp: null }, cues);
		return createElement(
			FullscreenFrame,
			{ fullscreen: screen.current } as never,
			createElement("header"),
		);
	};
	mounted = await render(createElement(Probe));
	const isHidden = () =>
		mounted?.container
			.querySelector("[data-testid=fullscreen-header]")
			?.className.includes("-translate-y-full");
	return { cues, isHidden, screen, Probe };
}

describe("the fullscreen header (LESE-373)", () => {
	afterEach(() => {
		db.save = () => {};
		mounted?.unmount();
		mounted = null;
		for (const key of ["fullscreenElement", "exitFullscreen"])
			Reflect.deleteProperty(document, key);
		Reflect.deleteProperty(window, "matchMedia");
	});

	it("leaves the screen in the Android app, and a tap that brings the bars brings it too", async () => {
		db.settings = { readerFullscreen: true };
		await onPlatform("android");
		const { cues, isHidden } = await mountHeader();
		expect(isHidden(), "no band where the status bar was").toBe(true);
		act(() => cues.cue("show"));
		expect(isHidden()).toBe(false);
		act(() => cues.cue("hide"));
		expect(isHidden(), "the user's move takes it away with the bars").toBe(true);
		act(() => cues.cue("toggle"));
		expect(isHidden(), "a page's middle tap toggles it").toBe(false);
	});

	it("enters fullscreen with the header away, even when it was shown as fullscreen was left", async () => {
		db.settings = { readerFullscreen: true };
		await onPlatform("android");
		const { cues, isHidden, screen, Probe } = await mountHeader();
		db.save = (patch) => Object.assign(db.settings, patch);
		act(() => cues.cue("show"));
		act(() => screen.current?.exit());
		await mounted?.rerender(createElement(Probe));
		expect(screen.current?.isOn).toBe(false);
		act(() => screen.current?.toggle());
		await mounted?.rerender(createElement(Probe));
		expect(screen.current?.isOn).toBe(true);
		expect(isHidden()).toBe(true);
	});

	it("keeps fullscreen through a rotation: the header the relayout brought goes again (LESE-392)", async () => {
		db.settings = { readerFullscreen: true };
		const listeners = new Set<() => void>();
		Object.defineProperty(window, "matchMedia", {
			value: (query: string) => ({
				matches: false,
				addEventListener: (_: string, fn: () => void) => {
					if (query === "(orientation: portrait)") listeners.add(fn);
				},
				removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
			}),
			configurable: true,
		});
		await onPlatform("android");
		const { cues, isHidden, screen, Probe } = await mountHeader();
		db.save = (patch) => Object.assign(db.settings, patch);
		act(() => cues.cue("show"));
		act(() => {
			for (const rotate of listeners) rotate();
		});
		expect(screen.current?.isOn).toBe(true);
		expect(isHidden()).toBe(true);
		act(() => screen.current?.exit());
		await mounted?.rerender(createElement(Probe));
		expect(screen.current?.isOn).toBe(false);
		expect(listeners.size, "out of fullscreen a rotation is the reader's own").toBe(0);
	});

	it("keeps the header in RSVP on touch, where a tap never reaches the bars", async () => {
		db.settings = { readerFullscreen: true };
		await onPlatform("android");
		const { useReaderFullscreen } = await import("../../../reader/shell/fullscreen-frame");
		const result = { current: null as ReturnType<typeof useReaderFullscreen> };
		const Probe = () => {
			result.current = useReaderFullscreen({ rsvp: {} } as never, null);
			return null;
		};
		mounted = await render(createElement(Probe));
		expect(result.current?.isOn).toBe(true);
		expect(result.current?.hidesHeader).toBe(false);
	});

	it("follows the bar when it opens itself, so a later middle tap hides both", async () => {
		db.settings = { readerFullscreen: true };
		await onPlatform("android");
		const { useBarShown } = await import("../../../reader/shell/use-bar-shown");
		const { cues, isHidden } = await mountHeader();
		const bar = { current: null as unknown as ReturnType<typeof useBarShown> };
		const view = { ...cues, pagesIn: null } as never;
		const Bar = () => {
			bar.current = useBarShown(view);
			return null;
		};
		const barRoot = await render(createElement(Bar));
		act(() => bar.current[1]());
		expect(bar.current[0], "a drag on the resting bar opens it").toBe(true);
		expect(isHidden(), "and brings the header").toBe(false);
		act(() => cues.cue("toggle"));
		expect(bar.current[0]).toBe(false);
		expect(isHidden()).toBe(true);
		barRoot.unmount();
	});

	async function onWeb(isCoarse: boolean) {
		Object.defineProperty(document, "fullscreenEnabled", { value: true, configurable: true });
		Object.defineProperty(document, "fullscreenElement", {
			value: document.documentElement,
			configurable: true,
		});
		Object.defineProperty(document, "exitFullscreen", {
			value: () => Promise.resolve(),
			configurable: true,
		});
		Object.defineProperty(window, "matchMedia", {
			value: (query: string) => ({
				matches: query === "(pointer: fine)" && !isCoarse,
				addEventListener: () => {},
				removeEventListener: () => {},
			}),
			configurable: true,
		});
		await onPlatform("web");
		return mountHeader();
	}

	it("on the web with a fine pointer, a click leaves it to the top edge", async () => {
		const { cues, isHidden } = await onWeb(false);
		expect(isHidden()).toBe(true);
		act(() => cues.cue("show"));
		expect(isHidden()).toBe(true);
	});

	it("on the web on touch, a tap brings it as in the app", async () => {
		const { cues, isHidden } = await onWeb(true);
		act(() => cues.cue("show"));
		expect(isHidden()).toBe(false);
	});
});
