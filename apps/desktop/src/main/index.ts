import { app, ipcMain, nativeTheme, screen } from "electron";
import { CHANNELS, type TrayAction } from "../shared/ipc-contract";
import { appMenuStatus, initAppMenu, offerAppMenuOnce, registerAppMenuHandler } from "./app-menu";
import { applyLaunchOnLogin, wasStartedHidden } from "./autostart";
import { registerConnectorHandlers } from "./connectors";
import { closeDb, registerDbHandlers, watchForAbandonedTransactions } from "./db-host";
import {
	createLinkThrottle,
	deliverDeepLinks,
	extractDeepLinkUrls,
	ownAppImage,
	queueColdStartUrls,
	registerDeepLinkScheme,
	wantsToggle,
	watchForPageReload,
} from "./deep-link";
import {
	currentSettings,
	loadDesktopSettings,
	registerDesktopSettingsHandlers,
} from "./desktop-settings";
import { isE2E } from "./e2e-hooks";
import { requestFlush } from "./flush";
import {
	enableGlobalShortcutsPortal,
	setToggleHotkey,
	TOGGLE_ARG,
	toggleHotkeyStatus,
} from "./hotkey";
import { registerIpcHandlers, senderWindow } from "./ipc";
import { preferSecretService, registerSecretHandlers } from "./keyring";
import { markQuitting } from "./lifecycle";
import { installOriginalsProtocolHandler, registerOriginalsHandlers } from "./originals";
import { registerPairingHandlers } from "./pairing";
import { readPrefs, writePrefs } from "./prefs-file";
import { installAppProtocolHandler, registerPrivilegedSchemes } from "./protocol";
import { registerSerialFetchHandler } from "./serial-fetch-host";
import { createTray, detectTrayAvailable, updateTrayMenu } from "./tray";
import { registerUpdaterHandlers } from "./updater-host";
import { installWebContentsGuard } from "./web-contents-guard";
import {
	createMainWindow,
	focusMainWindow,
	getMainWindow,
	hideMainWindow,
	isMainWindowInFront,
} from "./window";
import { registerWindowBackgroundHandler, startBackground } from "./window-background";
import { chooseWindowFrame, isHyprland } from "./window-frame";
import { chooseBounds, parseSaved, trackWindowState } from "./window-state";

// Before anything reads userData: tests get a throwaway profile, and a dev run must
// never read or overwrite the installed app's data.
if (isE2E()) {
	const dir = process.env.LESEFLUSS_E2E_USERDATA;
	if (!dir) throw new Error("LESEFLUSS_E2E_USERDATA is required when LESEFLUSS_E2E=1");
	app.setPath("userData", dir);
} else if (!app.isPackaged) {
	app.setPath("userData", `${app.getPath("userData")}-dev`);
}
preferSecretService();
enableGlobalShortcutsPortal();

// Longer than a held key's autorepeat, shorter than two deliberate presses.
const allowToggle = createLinkThrottle({ minIntervalMs: 400, max: 30, windowMs: 60_000 });
let hasTray = false;

function hideToTray(): void {
	hideMainWindow();
	void requestFlush(getMainWindow(), "hide");
}

function toggleMainWindow(): void {
	if (!allowToggle()) return;
	if (!isMainWindowInFront()) focusMainWindow();
	else if (hasTray) hideToTray();
	// Hidden with no tray, it would only come back by the shortcut or a second start.
	else getMainWindow()?.minimize();
}

// From the tray the window never has focus (the menu took it), so the tray goes by
// whether the window is on screen.
function toggleFromTray(): void {
	const win = getMainWindow();
	if (win?.isVisible() && !win.isMinimized()) hideToTray();
	else focusMainWindow();
}

function sendTrayAction(action: TrayAction): void {
	focusMainWindow();
	getMainWindow()?.webContents.send(CHANNELS.trayAction, action);
}

let quitPhase: "running" | "flushing" | "flushed" = "running";

if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	registerPrivilegedSchemes();
	installWebContentsGuard();

	queueColdStartUrls(process.argv);
	app.on("second-instance", (_event, argv) => {
		if (wantsToggle(argv, TOGGLE_ARG)) toggleMainWindow();
		else focusMainWindow();
		deliverDeepLinks(extractDeepLinkUrls(argv));
	});
	app.on("window-all-closed", () => app.quit());
	// The reading position is saved before anything closes: the page flushes, then the
	// window goes and will-quit closes the database.
	app.on("before-quit", (event) => {
		markQuitting();
		if (quitPhase === "flushed") return;
		event.preventDefault();
		if (quitPhase === "flushing") return;
		quitPhase = "flushing";
		void requestFlush(getMainWindow(), "quit").then(() => {
			quitPhase = "flushed";
			app.quit();
		});
	});
	let isDbClosed = false;
	app.on("will-quit", (event) => {
		if (isDbClosed) return;
		// The WAL is checkpointed on close; quitting first could leave it for the next start.
		event.preventDefault();
		void closeDb().finally(() => {
			isDbClosed = true;
			app.quit();
		});
	});

	void app
		.whenReady()
		.then(() => {
			installAppProtocolHandler();
			installOriginalsProtocolHandler();
			registerIpcHandlers();
			registerOriginalsHandlers();
			registerDbHandlers();
			registerSecretHandlers();
			registerConnectorHandlers();
			registerPairingHandlers();
			registerSerialFetchHandler();
			registerUpdaterHandlers();
			// Tests must not make a throwaway build the system's lesefluss:// handler.
			if (!isE2E()) registerDeepLinkScheme();
			const userData = app.getPath("userData");
			const prefs = readPrefs(userData);
			const settings = loadDesktopSettings(userData);
			const frame = chooseWindowFrame({
				platform: process.platform,
				desktop: process.env.XDG_CURRENT_DESKTOP,
				useSystemTitleBar: settings.useSystemTitleBar,
			});
			const bounds = chooseBounds(parseSaved(prefs.windowState), screen.getAllDisplays());
			const startHidden = wasStartedHidden(process.argv);
			registerWindowBackgroundHandler(userData);
			const win = createMainWindow(bounds, frame, {
				startHidden,
				background: startBackground(prefs.windowBackground, nativeTheme.shouldUseDarkColors),
				onCloseRequest(event) {
					event.preventDefault();
					if (currentSettings().runInBackground && hasTray) hideToTray();
					else app.quit();
				},
				onVisibilityChange: (isVisible) => updateTrayMenu({ isVisible }),
			});
			watchForAbandonedTransactions(win);
			watchForPageReload(win);
			trackWindowState(win, (windowState) => writePrefs(userData, { windowState }), {
				reportsMaximized: !isHyprland(process.env.XDG_CURRENT_DESKTOP),
			});

			const bindHotkey = (accelerator: string) => {
				const status = setToggleHotkey(accelerator, toggleMainWindow);
				updateTrayMenu({ accelerator: status.state === "works" ? accelerator : "" });
			};
			updateTrayMenu({ isVisible: !startHidden });
			bindHotkey(settings.toggleHotkey);
			registerDesktopSettingsHandlers(
				{ launchOnLogin: applyLaunchOnLogin, toggleHotkey: bindHotkey },
				() => ({ tray: hasTray, hotkey: toggleHotkeyStatus(), appMenu: appMenuStatus() }),
			);
			registerAppMenuHandler();
			// Like the scheme handler: a throwaway test build never touches the user's menu.
			const appImage = isE2E() ? null : ownAppImage(process.env, process.execPath, app.isPackaged);
			void initAppMenu(appImage);
			offerAppMenuOnce(win, userData, startHidden);
			ipcMain.handle(CHANNELS.trayContinueBook, (event, payload: unknown) => {
				senderWindow(event);
				const title = (payload as { title?: unknown } | null)?.title;
				updateTrayMenu({
					continueTitle: typeof title === "string" && title.trim() ? title.slice(0, 500) : null,
				});
			});
			// Written again on every start: an AppImage that moved would leave a dead entry.
			if (settings.launchOnLogin) {
				void applyLaunchOnLogin(true).catch((err) => console.warn("autostart:", err));
			}
			void detectTrayAvailable().then((available) => {
				hasTray = createTray(
					{
						toggle: toggleFromTray,
						continue: () => sendTrayAction("continue"),
						settings: () => sendTrayAction("settings"),
						quit: () => app.quit(),
					},
					available,
				);
				// Without a tray a window started hidden could only come back by the shortcut.
				if (startHidden && !hasTray) focusMainWindow();
			});
		})
		.catch((err) => {
			// Without a window nothing would ever quit, and the process would hold the lock.
			console.error("startup failed:", err);
			app.quit();
		});
}
