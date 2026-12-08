import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type BrowserWindow, dialog, ipcMain } from "electron";
import { CHANNELS } from "../shared/ipc-contract";
import { appIconPath } from "./app-icon";
import { applicationsDir, desktopExecArg, runOutsideAppImage } from "./deep-link";
import { senderWindow } from "./ipc";
import { readPrefs, writePrefs } from "./prefs-file";

// "Add Lesefluss to the app menu" for the AppImage (LESE-398). An AppImage installs
// nothing, so without this entry the app is missing from the launcher. Whether the
// entry exists is the setting: a user who deletes the file has turned it off.

const MENU_DESKTOP_FILE = "lesefluss.desktop";
const ICON_NAME = "lesefluss";
/** Marks the entry as this switch's own: a lesefluss.desktop without it (a package's, the user's) is never touched. */
const OWN_MARKER = "X-Lesefluss-AppImage=true";

export type AppMenuPaths = { appsDir: string; entry: string; iconDir: string; icon: string };

export function appMenuPaths(env: NodeJS.ProcessEnv, home: string): AppMenuPaths {
	const appsDir = applicationsDir(env, home);
	const iconDir = path.join(path.dirname(appsDir), "icons", "hicolor", "512x512", "apps");
	return {
		appsDir,
		entry: path.join(appsDir, MENU_DESKTOP_FILE),
		iconDir,
		icon: path.join(iconDir, `${ICON_NAME}.png`),
	};
}

/** null when the path cannot be written into a single-line key. StartupWMClass matches desktopName in electron-builder.yml. */
export function appMenuEntry(appImage: string): string | null {
	if (!appImage || /[\r\n]/.test(appImage)) return null;
	return [
		"[Desktop Entry]",
		"Type=Application",
		"Name=Lesefluss",
		"Comment=Read books and articles faster",
		`Exec=${desktopExecArg(appImage)} %U`,
		`Icon=${ICON_NAME}`,
		"Terminal=false",
		"Categories=Office;Viewer;",
		"StartupWMClass=lesefluss",
		OWN_MARKER,
		"",
	].join("\n");
}

export async function writeAppMenuEntry(
	appImage: string,
	paths: AppMenuPaths,
	icon: Uint8Array,
): Promise<void> {
	const content = appMenuEntry(appImage);
	if (!content)
		throw new Error("app menu: the AppImage's path cannot be written to a .desktop file");
	if (existsSync(paths.entry) && !hasAppMenuEntry(paths))
		throw new Error("app menu: another lesefluss.desktop is in the way");
	await mkdir(paths.iconDir, { recursive: true });
	await writeFile(paths.icon, icon);
	await mkdir(paths.appsDir, { recursive: true });
	await writeFile(paths.entry, content, "utf8");
}

export async function removeAppMenuEntry(paths: AppMenuPaths): Promise<void> {
	if (!hasAppMenuEntry(paths)) return;
	await rm(paths.entry, { force: true });
	await rm(paths.icon, { force: true });
}

/** Only an entry this switch wrote counts as on. */
export function hasAppMenuEntry(paths: AppMenuPaths): boolean {
	try {
		return readFileSync(paths.entry, "utf8").split("\n").includes(OWN_MARKER);
	} catch {
		return false;
	}
}

let appImagePath: string | null = null;
let queue: Promise<unknown> = Promise.resolve();

function paths(): AppMenuPaths {
	return appMenuPaths(process.env, os.homedir());
}

async function refreshDesktopDatabase(dir: string): Promise<void> {
	// Most launchers watch the folder; the cache refresh is for the rest.
	await runOutsideAppImage("update-desktop-database", [dir]).catch(() => {});
}

/** null outside an AppImage: no switch and no offer there. */
export function appMenuStatus(): boolean | null {
	return appImagePath ? hasAppMenuEntry(paths()) : null;
}

/** One change at a time, so two quick toggles never leave the file out of step with the switch. */
export function setAppMenuEntry(enabled: boolean): Promise<boolean> {
	const run = queue.then(async () => {
		if (!appImagePath) throw new Error("app menu: only the AppImage has a menu entry to manage");
		const target = paths();
		if (enabled) await writeAppMenuEntry(appImagePath, target, await readFile(appIconPath()));
		else await removeAppMenuEntry(target);
		await refreshDesktopDatabase(target.appsDir);
		return hasAppMenuEntry(target);
	});
	queue = run.catch(() => {});
	return run;
}

/**
 * On every AppImage start: an existing entry is rewritten to the AppImage's current
 * path, since a moved or updated file would leave it starting nothing. Sets the
 * AppImage before its first await, so the offer and the switch can follow at once.
 */
export async function initAppMenu(appImage: string | null): Promise<void> {
	appImagePath = appImage;
	if (!appImage || !hasAppMenuEntry(paths())) return;
	await setAppMenuEntry(true).catch((err) => console.warn("app menu:", err));
}

/** Whether the first-start offer is due: an AppImage with no entry that was never asked. */
export function shouldOfferAppMenu(state: {
	appImage: string | null;
	hasEntry: boolean;
	wasOffered: boolean;
	startHidden: boolean;
}): boolean {
	return !!state.appImage && !state.hasEntry && !state.wasOffered && !state.startHidden;
}

/** Resolves true when the user chose to add the entry. */
async function askToAddAppMenu(win: BrowserWindow): Promise<boolean> {
	const { response } = await dialog.showMessageBox(win, {
		type: "question",
		title: "Lesefluss",
		message: "Add Lesefluss to the app menu?",
		detail:
			"Lesefluss then shows up in your launcher like other apps. Keep the AppImage in a lasting place, such as ~/Applications rather than Downloads: the menu entry follows it, and updates replace it in place. You can change this in Settings › Desktop.",
		buttons: ["Add to app menu", "Not now"],
		defaultId: 0,
		cancelId: 1,
		noLink: true,
	});
	return response === 0;
}

/** Asks once per profile, after the app has loaded; any answer, or closing the box, counts as asked. */
export function offerAppMenuOnce(win: BrowserWindow, userData: string, startHidden: boolean): void {
	const due = shouldOfferAppMenu({
		appImage: appImagePath,
		hasEntry: existsSync(paths().entry),
		wasOffered: readPrefs(userData).appMenuOffered === true,
		startHidden,
	});
	if (!due) return;
	const ask = () => {
		writePrefs(userData, { appMenuOffered: true });
		void askToAddAppMenu(win)
			.then((add) => (add ? setAppMenuEntry(true) : false))
			.catch((err) => console.warn("app menu:", err));
	};
	if (win.webContents.isLoading()) win.webContents.once("did-finish-load", ask);
	else ask();
}

export function registerAppMenuHandler(): void {
	ipcMain.handle(CHANNELS.desktopAppMenuSet, (event, enabled: unknown) => {
		senderWindow(event);
		if (typeof enabled !== "boolean") throw new Error("app menu: the switch must be a boolean");
		return setAppMenuEntry(enabled);
	});
}
