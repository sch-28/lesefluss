import { describe, expect, it, vi } from "vitest";
import { DEFAULT_DESKTOP_SETTINGS } from "../shared/ipc-contract";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock("./ipc", () => ({ senderWindow: () => null }));

const { parseDesktopSettings, parseSettingsPatch } = await import("./desktop-settings");

describe("parseDesktopSettings", () => {
	it("defaults: run in background on, start on login off, Ctrl+Alt+L", () => {
		expect(parseDesktopSettings({})).toEqual(DEFAULT_DESKTOP_SETTINGS);
		expect(DEFAULT_DESKTOP_SETTINGS).toMatchObject({
			runInBackground: true,
			launchOnLogin: false,
			toggleHotkey: "Control+Alt+L",
		});
	});

	it("keeps what is stored, and an empty shortcut as off", () => {
		expect(
			parseDesktopSettings({
				runInBackground: false,
				launchOnLogin: true,
				toggleHotkey: "",
				useSystemTitleBar: true,
			}),
		).toEqual({
			runInBackground: false,
			launchOnLogin: true,
			toggleHotkey: "",
			useSystemTitleBar: true,
		});
	});

	it("falls back for a hand-edited value it cannot use", () => {
		const prefs = { runInBackground: "yes", toggleHotkey: "Control+C" } as never;
		expect(parseDesktopSettings(prefs)).toEqual(DEFAULT_DESKTOP_SETTINGS);
	});
});

describe("parseSettingsPatch", () => {
	it("takes known settings", () => {
		expect(parseSettingsPatch({ runInBackground: false, toggleHotkey: "Alt+Shift+K" })).toEqual({
			runInBackground: false,
			toggleHotkey: "Alt+Shift+K",
		});
		expect(parseSettingsPatch({ toggleHotkey: "" })).toEqual({ toggleHotkey: "" });
	});

	it.each([
		["not an object", null],
		["an array", []],
		["an unknown key", { autoUpdate: true }],
		["a flag that is not a boolean", { launchOnLogin: "true" }],
		["a reserved shortcut", { toggleHotkey: "Control+V" }],
		["a shortcut that is not one", { toggleHotkey: "L" }],
	])("refuses %s", (_why, value) => {
		expect(() => parseSettingsPatch(value)).toThrow();
	});
});
