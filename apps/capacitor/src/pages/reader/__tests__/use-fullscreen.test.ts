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

	it("turning it on saves the choice for the next book and keeps the reader header", async () => {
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
			useReaderFullscreen({ rsvp: { handle: { current: { pause } } } } as never);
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
