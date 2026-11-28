import { app } from "electron";

// A packaged app never reads these: a dev server URL would make any origin "the
// app" (window, navigation, IPC), and the e2e switch redirects userData.

/** The Vite dev server the window loads in a dev run, else undefined. */
export const DEV_URL = app.isPackaged ? undefined : process.env.LESEFLUSS_DEV_URL;

export function isE2E(): boolean {
	return !app.isPackaged && process.env.LESEFLUSS_E2E === "1";
}
