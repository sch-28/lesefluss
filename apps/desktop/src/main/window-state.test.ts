import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	chooseBounds,
	DEFAULT_HEIGHT,
	DEFAULT_WIDTH,
	MIN_HEIGHT,
	MIN_WIDTH,
	parseSaved,
	trackWindowState,
} from "./window-state";

const PRIMARY = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } };

describe("chooseBounds", () => {
	it("opens at the default size without a saved state", () => {
		expect(chooseBounds(null, [PRIMARY])).toEqual({
			width: DEFAULT_WIDTH,
			height: DEFAULT_HEIGHT,
			maximized: false,
		});
	});

	it("restores size, position and maximised state on a connected display", () => {
		expect(
			chooseBounds({ x: 100, y: 50, width: 1000, height: 700, maximized: true }, [PRIMARY]),
		).toEqual({
			x: 100,
			y: 50,
			width: 1000,
			height: 700,
			maximized: true,
		});
	});

	it("centres a window saved on a monitor that is gone", () => {
		const bounds = chooseBounds({ x: 3000, y: 50, width: 1000, height: 700, maximized: false }, [
			PRIMARY,
		]);
		expect(bounds.x).toBeUndefined();
		expect(bounds.y).toBeUndefined();
	});

	it("never opens smaller than the minimum", () => {
		const bounds = chooseBounds({ width: 200, height: 100, maximized: false }, [PRIMARY]);
		expect(bounds).toMatchObject({ width: MIN_WIDTH, height: MIN_HEIGHT });
	});
});

describe("parseSaved", () => {
	it("refuses anything that is not a saved window", () => {
		expect(parseSaved(undefined)).toBeNull();
		expect(parseSaved({ width: "wide" })).toBeNull();
		expect(parseSaved({ width: 900, height: 700 })).toEqual({
			x: undefined,
			y: undefined,
			width: 900,
			height: 700,
			maximized: false,
		});
	});
});

type Rect = { x: number; y: number; width: number; height: number };

// Like Electron on Wayland: getNormalBounds() never moves off the first size.
function fakeWindow(first: Rect) {
	const emitter = new EventEmitter();
	const state = { bounds: first, maximized: false };
	const win = {
		on: (event: string, listener: () => void) => emitter.on(event, listener),
		getBounds: () => state.bounds,
		getNormalBounds: () => first,
		isMaximized: () => state.maximized,
		isMinimized: () => false,
		isFullScreen: () => false,
		isDestroyed: () => false,
	};
	return {
		win,
		resize(bounds: Rect) {
			state.bounds = bounds;
			emitter.emit("resize");
		},
		maximize(bounds: Rect) {
			state.maximized = true;
			state.bounds = bounds;
			emitter.emit("maximize");
		},
		close: () => emitter.emit("close"),
	};
}

describe("trackWindowState", () => {
	const FIRST = { x: 0, y: 0, width: 1054, height: 1084 };
	const SCREEN = { x: 0, y: 0, width: 2560, height: 1440 };
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("saves the size the window was resized to, not the stale normal bounds", () => {
		const saved: unknown[] = [];
		const window = fakeWindow(FIRST);
		trackWindowState(window.win, (state) => saved.push(state));
		window.resize({ x: 10, y: 20, width: 1280, height: 900 });
		vi.runAllTimers();
		expect(saved.at(-1)).toEqual({ x: 10, y: 20, width: 1280, height: 900, maximized: false });
	});

	it("keeps the un-maximised size and saves the maximised state on close", () => {
		const saved: unknown[] = [];
		const window = fakeWindow(FIRST);
		trackWindowState(window.win, (state) => saved.push(state));
		window.resize({ x: 10, y: 20, width: 1280, height: 900 });
		vi.runAllTimers();
		window.maximize(SCREEN);
		window.close();
		expect(saved.at(-1)).toEqual({ x: 10, y: 20, width: 1280, height: 900, maximized: true });
	});

	it("never saves a maximised state the compositor reports for every window (Hyprland)", () => {
		const saved: unknown[] = [];
		const window = fakeWindow(FIRST);
		trackWindowState(window.win, (state) => saved.push(state), { reportsMaximized: false });
		window.maximize({ x: 0, y: 0, width: 1012, height: 722 });
		window.resize({ x: 0, y: 0, width: 1920, height: 1080 });
		window.close();
		expect(saved.at(-1)).toEqual({ x: 0, y: 0, width: 1920, height: 1080, maximized: false });
	});

	it("does not take a resize that lands before the maximised flag for the normal size (X11)", () => {
		const saved: unknown[] = [];
		const window = fakeWindow(FIRST);
		trackWindowState(window.win, (state) => saved.push(state));
		window.resize({ x: 10, y: 20, width: 1280, height: 900 });
		vi.runAllTimers();
		window.resize(SCREEN);
		window.maximize(SCREEN);
		vi.runAllTimers();
		expect(saved.at(-1)).toEqual({ x: 10, y: 20, width: 1280, height: 900, maximized: true });
	});
});
