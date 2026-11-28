import { app, screen } from "electron";
import { closeDb, registerDbHandlers, watchForAbandonedTransactions } from "./db-host";
import {
	deliverDeepLinks,
	extractDeepLinkUrls,
	queueColdStartUrls,
	registerDeepLinkScheme,
	watchForPageReload,
} from "./deep-link";
import { isE2E } from "./e2e-hooks";
import { registerIpcHandlers } from "./ipc";
import { preferSecretService, registerSecretHandlers } from "./keyring";
import { installOriginalsProtocolHandler, registerOriginalsHandlers } from "./originals";
import { readPrefs, writePrefs } from "./prefs-file";
import { installAppProtocolHandler, registerPrivilegedSchemes } from "./protocol";
import { registerUpdaterHandlers } from "./updater-host";
import { installWebContentsGuard } from "./web-contents-guard";
import { createMainWindow, focusMainWindow } from "./window";
import { chooseWindowFrame } from "./window-frame";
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

if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	registerPrivilegedSchemes();
	installWebContentsGuard();

	queueColdStartUrls(process.argv);
	app.on("second-instance", (_event, argv) => {
		focusMainWindow();
		deliverDeepLinks(extractDeepLinkUrls(argv));
	});
	app.on("window-all-closed", () => app.quit());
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
			registerUpdaterHandlers();
			// Tests must not make a throwaway build the system's lesefluss:// handler.
			if (!isE2E()) registerDeepLinkScheme();
			const userData = app.getPath("userData");
			const prefs = readPrefs(userData);
			const frame = chooseWindowFrame({
				platform: process.platform,
				desktop: process.env.XDG_CURRENT_DESKTOP,
				useSystemTitleBar: prefs.useSystemTitleBar === true,
			});
			const bounds = chooseBounds(parseSaved(prefs.windowState), screen.getAllDisplays());
			const win = createMainWindow(bounds, frame);
			watchForAbandonedTransactions(win);
			watchForPageReload(win);
			trackWindowState(win, (windowState) => writePrefs(userData, { windowState }));
		})
		.catch((err) => {
			// Without a window nothing would ever quit, and the process would hold the lock.
			console.error("startup failed:", err);
			app.quit();
		});
}
