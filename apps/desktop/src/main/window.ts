import path from "node:path";
import { app, BrowserWindow, Menu } from "electron";
import {
	CHANNELS,
	encodeFrame,
	FRAME_ARG,
	VERSION_ARG,
	type WindowFrame,
} from "../shared/ipc-contract";
import { appIcon } from "./app-icon";
import { attachDebugLogging } from "./debug";
import { DEV_URL, isE2E } from "./dev-env";
import { e2eRecordWebPreferences } from "./e2e-hooks";
import { isQuittingApp } from "./lifecycle";
import { APP_ORIGIN } from "./protocol";
import { TITLE_BAR_HEIGHT } from "./window-frame";
import { type InitialBounds, MIN_HEIGHT, MIN_WIDTH } from "./window-state";

let mainWindow: BrowserWindow | null = null;
// Hidden before it was ever shown (started from the login entry, or hidden while loading).
let isHiddenToTray = false;

export type WindowBehaviour = {
	startHidden: boolean;
	/** Shown until the page paints (startBackground). */
	background: string;
	/** Every close that is not part of a quit; the window closes unless it calls preventDefault. */
	onCloseRequest(event: Electron.Event): void;
	onVisibilityChange(isVisible: boolean): void;
};

export function createMainWindow(
	initial: InitialBounds,
	frame: WindowFrame,
	behaviour: WindowBehaviour,
): BrowserWindow {
	// The app draws all its chrome; the default File/Edit menu has no place in it.
	Menu.setApplicationMenu(null);
	const isCustom = frame.frame === "custom";
	const webPreferences = {
		preload: path.join(__dirname, "preload.cjs"),
		contextIsolation: true,
		sandbox: true,
		nodeIntegration: false,
		webviewTag: false,
		spellcheck: false,
		additionalArguments: [`${FRAME_ARG}${encodeFrame(frame)}`, `${VERSION_ARG}${app.getVersion()}`],
	};
	if (isE2E()) e2eRecordWebPreferences({ ...webPreferences });
	const win = new BrowserWindow({
		title: "Lesefluss",
		width: initial.width,
		height: initial.height,
		x: initial.x,
		y: initial.y,
		minWidth: MIN_WIDTH,
		minHeight: MIN_HEIGHT,
		backgroundColor: behaviour.background,
		icon: process.platform === "linux" || !app.isPackaged ? appIcon() : undefined,
		autoHideMenuBar: true,
		show: false,
		// Linux: no frame at all, the app's bar drags and holds the buttons. Windows keeps
		// its own buttons (snap layouts) over the app's bar.
		frame: !isCustom || process.platform === "win32",
		...(isCustom && process.platform === "win32"
			? {
					titleBarStyle: "hidden" as const,
					titleBarOverlay: {
						// ui-rules-allow: hex-colour -- Windows' own caption buttons, drawn over the app's bar
						color: "#00000000",
						// ui-rules-allow: hex-colour -- Windows' own caption buttons, drawn over the app's bar
						symbolColor: "#a1a1aa",
						height: TITLE_BAR_HEIGHT,
					},
				}
			: {}),
		webPreferences,
	});

	isHiddenToTray = behaviour.startHidden;
	win.once("ready-to-show", () => {
		if (isHiddenToTray) {
			// maximize() would show the window; it waits for the first show instead.
			if (initial.maximized) win.once("show", () => win.maximize());
			return;
		}
		if (initial.maximized) win.maximize();
		win.show();
	});
	win.on("close", (event) => {
		if (!isQuittingApp()) behaviour.onCloseRequest(event);
	});
	win.on("show", () => behaviour.onVisibilityChange(!win.isMinimized()));
	win.on("hide", () => behaviour.onVisibilityChange(false));
	win.on("minimize", () => behaviour.onVisibilityChange(false));
	win.on("restore", () => behaviour.onVisibilityChange(win.isVisible()));
	const sendMaximized = () => {
		if (!win.isDestroyed()) win.webContents.send(CHANNELS.windowMaximizeChanged, win.isMaximized());
	};
	win.on("maximize", sendMaximized);
	win.on("unmaximize", sendMaximized);
	win.on("closed", () => {
		if (mainWindow === win) mainWindow = null;
	});

	reloadAfterCrash(win);
	attachDebugLogging(win);
	void win.loadURL(DEV_URL ?? `${APP_ORIGIN}/`);
	mainWindow = win;
	return win;
}

const CRASH_RELOAD_PAUSE_MS = 10_000;

// A closed window only hides to the tray, so a page left dead would stay blank until
// Quit. A page that dies again right away stays down rather than loop.
function reloadAfterCrash(win: BrowserWindow): void {
	let lastReload = 0;
	win.webContents.on("render-process-gone", (_event, details) => {
		if (details.reason === "clean-exit" || win.isDestroyed()) return;
		const now = Date.now();
		if (now - lastReload < CRASH_RELOAD_PAUSE_MS) return;
		lastReload = now;
		win.webContents.reload();
	});
}

export function getMainWindow(): BrowserWindow | null {
	return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

export function hideMainWindow(): void {
	const win = getMainWindow();
	if (!win) return;
	isHiddenToTray = true;
	win.hide();
}

/** In front of the user: the shortcut and `--toggle` hide it from there. */
export function isMainWindowInFront(): boolean {
	const win = getMainWindow();
	return !!win && win.isVisible() && !win.isMinimized() && win.isFocused();
}

export function focusMainWindow(): void {
	const win = getMainWindow();
	if (!win) return;
	isHiddenToTray = false;
	if (!win.isVisible()) win.show();
	if (win.isMinimized()) win.restore();
	win.focus();
}
