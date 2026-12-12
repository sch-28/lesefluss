import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Window settings that are not secrets, in one JSON file in userData. Secrets go to
 * the OS keyring (LESE-126.4), never here.
 */
export type Prefs = {
	windowState?: unknown;
	/** "Use the system title bar" (Settings › Desktop, LESE-126.8); read when the window is made. */
	useSystemTitleBar?: boolean;
	runInBackground?: boolean;
	launchOnLogin?: boolean;
	toggleHotkey?: string;
	/** The page's last background, the window's colour before the page paints (LESE-298.1). */
	windowBackground?: string;
	/** The AppImage's first-start "Add to the app menu" question was asked (LESE-398). */
	appMenuOffered?: boolean;
};

export function readPrefs(dir: string): Prefs {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path.join(dir, "prefs.json"), "utf8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Prefs) : {};
	} catch {
		return {};
	}
}

/** Merges `patch` in; written to a temp file first, so a crash never leaves half a file. */
export function writePrefs(dir: string, patch: Prefs): void {
	const file = path.join(dir, "prefs.json");
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify({ ...readPrefs(dir), ...patch }), { mode: 0o600 });
	renameSync(temp, file);
}
