import path from "node:path";
import { app, BrowserWindow, Menu } from "electron";
import { CHANNELS, encodeFrame, FRAME_ARG, type WindowFrame } from "../shared/ipc-contract";
import { appIcon } from "./app-icon";
import { attachDebugLogging } from "./debug";
import { DEV_URL, isE2E } from "./dev-env";
import { e2eRecordWebPreferences } from "./e2e-hooks";
import { APP_ORIGIN } from "./protocol";
import { TITLE_BAR_HEIGHT } from "./window-frame";
import { type InitialBounds, MIN_HEIGHT, MIN_WIDTH } from "./window-state";

// The light theme's background (tokens.css), the app's first paint before a theme loads.
const BACKGROUND = "#fdfcfb";

let mainWindow: BrowserWindow | null = null;

export function createMainWindow(initial: InitialBounds, frame: WindowFrame): BrowserWindow {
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
		additionalArguments: [`${FRAME_ARG}${encodeFrame(frame)}`],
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
		backgroundColor: BACKGROUND,
		icon: process.platform === "linux" || !app.isPackaged ? appIcon() : undefined,
		autoHideMenuBar: true,
		show: false,
		// Linux: no frame at all, the app's bar drags and holds the buttons. Windows keeps
		// its own buttons (snap layouts) over the app's bar.
		frame: !isCustom || process.platform === "win32",
		...(isCustom && process.platform === "win32"
			? {
					titleBarStyle: "hidden" as const,
					titleBarOverlay: { color: "#00000000", symbolColor: "#a1a1aa", height: TITLE_BAR_HEIGHT },
				}
			: {}),
		webPreferences,
	});

	win.once("ready-to-show", () => {
		if (initial.maximized) win.maximize();
		win.show();
	});
	const sendMaximized = () => {
		if (!win.isDestroyed()) win.webContents.send(CHANNELS.windowMaximizeChanged, win.isMaximized());
	};
	win.on("maximize", sendMaximized);
	win.on("unmaximize", sendMaximized);
	win.on("closed", () => {
		if (mainWindow === win) mainWindow = null;
	});

	attachDebugLogging(win);
	void win.loadURL(DEV_URL ?? `${APP_ORIGIN}/`);
	mainWindow = win;
	return win;
}

export function getMainWindow(): BrowserWindow | null {
	return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

export function focusMainWindow(): void {
	const win = getMainWindow();
	if (!win) return;
	if (!win.isVisible()) win.show();
	if (win.isMinimized()) win.restore();
	win.focus();
}
