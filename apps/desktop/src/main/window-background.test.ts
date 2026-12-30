import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { THEME_REGISTRY } from "../../../capacitor/src/theme/registry";
import { CHANNELS } from "../shared/ipc-contract";

const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: (event: unknown, payload: unknown) => unknown) =>
			handlers.set(channel, handler),
	},
}));
const setBackgroundColor = vi.fn();
vi.mock("./ipc", () => ({ senderWindow: () => ({ setBackgroundColor }) }));

const { registerWindowBackgroundHandler, startBackground } = await import("./window-background");
const { readPrefs } = await import("./prefs-file");

const background = (id: string) => THEME_REGISTRY.find((t) => t.id === id)?.background;

let dir = "";
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
	handlers.clear();
	setBackgroundColor.mockClear();
});

describe("desktop window background", () => {
	it("starts in the registry's default theme for the system's light or dark", () => {
		expect(startBackground(undefined, false)).toBe(background("light"));
		expect(startBackground(undefined, true)).toBe(background("dark"));
		expect(startBackground("red; x", true)).toBe(background("dark"));
	});

	it("starts in the background the page last reported, and repaints the open window", () => {
		dir = mkdtempSync(path.join(os.tmpdir(), "lesefluss-bg-"));
		registerWindowBackgroundHandler(dir);
		const report = (color: unknown) => handlers.get(CHANNELS.windowBackground)?.({}, color);

		report(background("sepia"));
		expect(setBackgroundColor).toHaveBeenCalledWith(background("sepia"));
		expect(startBackground(readPrefs(dir).windowBackground, true)).toBe(background("sepia"));

		expect(() => report("url(x)")).toThrow();
		expect(() => report(42)).toThrow();
		expect(readPrefs(dir).windowBackground).toBe(background("sepia"));
	});
});
