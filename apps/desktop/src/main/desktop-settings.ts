import { ipcMain } from "electron";
import {
	CHANNELS,
	DEFAULT_DESKTOP_SETTINGS,
	type DesktopSettings,
	type DesktopStatus,
} from "../shared/ipc-contract";
import { isValidAccelerator } from "./accelerator";
import { senderWindow } from "./ipc";
import { type Prefs, readPrefs, writePrefs } from "./prefs-file";

/** What a hand-edited or older prefs.json holds, as settings; anything off falls back. */
export function parseDesktopSettings(prefs: Prefs): DesktopSettings {
	const flag = (value: unknown, fallback: boolean) =>
		typeof value === "boolean" ? value : fallback;
	const hotkey = prefs.toggleHotkey;
	return {
		runInBackground: flag(prefs.runInBackground, DEFAULT_DESKTOP_SETTINGS.runInBackground),
		launchOnLogin: flag(prefs.launchOnLogin, DEFAULT_DESKTOP_SETTINGS.launchOnLogin),
		toggleHotkey:
			typeof hotkey === "string" && (hotkey === "" || isValidAccelerator(hotkey))
				? hotkey
				: DEFAULT_DESKTOP_SETTINGS.toggleHotkey,
		useSystemTitleBar: flag(prefs.useSystemTitleBar, DEFAULT_DESKTOP_SETTINGS.useSystemTitleBar),
	};
}

/** A change from the page; throws on any key or value it may not set. */
export function parseSettingsPatch(value: unknown): Partial<DesktopSettings> {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("desktop settings: the change must be an object");
	}
	const patch: Partial<DesktopSettings> = {};
	for (const [key, item] of Object.entries(value)) {
		if (key === "runInBackground" || key === "launchOnLogin" || key === "useSystemTitleBar") {
			if (typeof item !== "boolean") throw new Error(`desktop settings: ${key} must be a boolean`);
			patch[key] = item;
		} else if (key === "toggleHotkey") {
			if (typeof item !== "string" || (item !== "" && !isValidAccelerator(item))) {
				throw new Error("desktop settings: not a shortcut Lesefluss can use");
			}
			patch.toggleHotkey = item;
		} else {
			throw new Error(`desktop settings: unknown setting ${key}`);
		}
	}
	return patch;
}

let dir = "";
let cached: DesktopSettings = DEFAULT_DESKTOP_SETTINGS;

export function loadDesktopSettings(userData: string): DesktopSettings {
	dir = userData;
	cached = parseDesktopSettings(readPrefs(userData));
	return cached;
}

/** Synchronous, for the window's close handler. */
export function currentSettings(): DesktopSettings {
	return cached;
}

export type SettingEffects = {
	launchOnLogin(enabled: boolean): Promise<void>;
	toggleHotkey(accelerator: string): void;
};

let queue: Promise<unknown> = Promise.resolve();

// One change at a time, so two quick toggles never write the autostart entry out of order.
function update(
	patch: Partial<DesktopSettings>,
	effects: SettingEffects,
): Promise<DesktopSettings> {
	const run = queue.then(async () => {
		const before = cached;
		// The entry first: a failed write leaves the setting as it was, never reporting a lie.
		if (patch.launchOnLogin !== undefined && patch.launchOnLogin !== before.launchOnLogin) {
			await effects.launchOnLogin(patch.launchOnLogin);
		}
		writePrefs(dir, patch);
		cached = { ...before, ...patch };
		// Also the same chord again: a retry once the app holding it has let go.
		if (patch.toggleHotkey !== undefined) effects.toggleHotkey(cached.toggleHotkey);
		return cached;
	});
	queue = run.catch(() => {});
	return run;
}

export function registerDesktopSettingsHandlers(
	effects: SettingEffects,
	status: () => DesktopStatus,
): void {
	ipcMain.handle(CHANNELS.desktopSettingsGet, (event) => {
		senderWindow(event);
		return cached;
	});
	ipcMain.handle(CHANNELS.desktopSettingsSet, (event, payload: unknown) => {
		senderWindow(event);
		return update(parseSettingsPatch(payload), effects);
	});
	ipcMain.handle(CHANNELS.desktopStatus, (event) => {
		senderWindow(event);
		return status();
	});
}
