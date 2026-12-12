import { ipcMain } from "electron";
import { DEFAULT_THEME_BY_MODE, themeDefinition } from "../../../capacitor/src/theme/registry";
import { CHANNELS } from "../shared/ipc-contract";
import { senderWindow } from "./ipc";
import { readPrefs, writePrefs } from "./prefs-file";

const HEX_BACKGROUND = /^#[0-9a-f]{6}$/i;

export function parseBackground(value: unknown): string | null {
	return typeof value === "string" && HEX_BACKGROUND.test(value) ? value.toLowerCase() : null;
}

/** The page's last background; before the page ever reported one, the default theme the system's light or dark picks. */
export function startBackground(saved: unknown, prefersDark: boolean): string {
	return (
		parseBackground(saved) ??
		themeDefinition(DEFAULT_THEME_BY_MODE[prefersDark ? "dark" : "light"]).background
	);
}

export function registerWindowBackgroundHandler(userData: string): void {
	let last = parseBackground(readPrefs(userData).windowBackground);
	ipcMain.handle(CHANNELS.windowBackground, (event, payload: unknown) => {
		const win = senderWindow(event);
		const color = parseBackground(payload);
		if (!color) throw new Error("window background: must be a #rrggbb colour");
		if (color === last) return;
		last = color;
		win.setBackgroundColor(color);
		writePrefs(userData, { windowBackground: color });
	});
}
