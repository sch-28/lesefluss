import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const native = vi.hoisted(() => ({
	setBrightness: vi.fn(async () => {}),
	setOrientation: vi.fn(async () => {}),
	setImmersive: vi.fn(async () => {}),
}));
const state = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => "android", isNativePlatform: () => true },
	registerPlugin: () => native,
}));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: { useSettings: () => ({ data: state.settings }) },
}));
const wakeLock = vi.hoisted(() => vi.fn());
vi.mock("../use-wake-lock", () => ({ useWakeLock: wakeLock }));

const { windowBrightnessFor, SYSTEM_BRIGHTNESS } = await import("../../../services/reader-window");
const { readerOrientationFor, useReaderWindow } = await import("../use-reader-window");

const DEFAULTS = {
	readerKeepScreenOn: false,
	readerOrientation: "auto",
	readerFullscreen: false,
	readerSystemBrightness: true,
	readerBrightness: 50,
	einkMode: false,
};

function Reader() {
	useReaderWindow();
	return null;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
});

describe("windowBrightnessFor", () => {
	it("is the system's by default, on e-ink and before settings load", () => {
		expect(windowBrightnessFor(DEFAULTS, false)).toBe(SYSTEM_BRIGHTNESS);
		expect(windowBrightnessFor({ ...DEFAULTS, readerSystemBrightness: false }, true)).toBe(
			SYSTEM_BRIGHTNESS,
		);
		expect(windowBrightnessFor(undefined, false)).toBe(SYSTEM_BRIGHTNESS);
	});

	it("is the stored percent, kept between 1 and 100", () => {
		const own = { readerSystemBrightness: false };
		expect(windowBrightnessFor({ ...own, readerBrightness: 30 }, false)).toBe(0.3);
		expect(windowBrightnessFor({ ...own, readerBrightness: 0 }, false)).toBe(0.01);
		expect(windowBrightnessFor({ ...own, readerBrightness: 250 }, false)).toBe(1);
		expect(windowBrightnessFor({ ...own, readerBrightness: Number.NaN }, false)).toBe(
			SYSTEM_BRIGHTNESS,
		);
	});
});

describe("readerOrientationFor", () => {
	it("reads an unknown value as auto", () => {
		expect(readerOrientationFor("landscape")).toBe("landscape");
		expect(readerOrientationFor("upside-down")).toBe("auto");
		expect(readerOrientationFor(undefined)).toBe("auto");
	});
});

describe("useReaderWindow", () => {
	it("asks nothing of the screen with today's defaults", async () => {
		state.settings = DEFAULTS;
		view = await render(<Reader />);
		expect(wakeLock).toHaveBeenCalledWith(false, "reader-keep-screen-on");
		expect(native.setOrientation).toHaveBeenCalledWith({ orientation: "auto" });
		expect(native.setBrightness).toHaveBeenCalledWith({ value: SYSTEM_BRIGHTNESS });
		expect(native.setImmersive).toHaveBeenCalledWith({ on: false });
	});

	it("applies each choice while a book is open and gives every one back on close", async () => {
		state.settings = {
			...DEFAULTS,
			readerKeepScreenOn: true,
			readerOrientation: "landscape",
			readerFullscreen: true,
			readerSystemBrightness: false,
			readerBrightness: 20,
		};
		view = await render(<Reader />);
		expect(wakeLock).toHaveBeenLastCalledWith(true, "reader-keep-screen-on");
		expect(native.setOrientation).toHaveBeenLastCalledWith({ orientation: "landscape" });
		expect(native.setBrightness).toHaveBeenLastCalledWith({ value: 0.2 });
		expect(native.setImmersive).toHaveBeenLastCalledWith({ on: true });

		act(() => view?.unmount());
		view = undefined;
		expect(native.setOrientation).toHaveBeenLastCalledWith({ orientation: "auto" });
		expect(native.setBrightness).toHaveBeenLastCalledWith({ value: SYSTEM_BRIGHTNESS });
		expect(native.setImmersive).toHaveBeenLastCalledWith({ on: false });
	});

	it("follows a change made while the book is open", async () => {
		state.settings = { ...DEFAULTS, readerSystemBrightness: false, readerBrightness: 40 };
		view = await render(<Reader />);
		state.settings = { ...DEFAULTS, readerSystemBrightness: true };
		await view.rerender(<Reader />);
		expect(native.setBrightness).toHaveBeenLastCalledWith({ value: SYSTEM_BRIGHTNESS });
	});
});
