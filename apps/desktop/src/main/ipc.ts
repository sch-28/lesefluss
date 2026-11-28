import { BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, ipcMain } from "electron";
import { CHANNELS } from "../shared/ipc-contract";
import { drainColdStartUrls } from "./deep-link";
import { DEV_URL } from "./dev-env";
import { openExternal } from "./external-open";
import { isAppNavigation } from "./navigation";
import { APP_ORIGIN } from "./protocol";

// Only the app's own page may call: a frame or page that got into a window by
// some other way gets nothing.
export function senderWindow(event: IpcMainInvokeEvent | IpcMainEvent): BrowserWindow {
	const url = event.senderFrame?.url ?? "";
	if (!isAppNavigation(url, APP_ORIGIN, DEV_URL) || event.senderFrame !== event.sender.mainFrame) {
		throw new Error("ipc: refused a call from outside the app");
	}
	const win = BrowserWindow.fromWebContents(event.sender);
	if (!win) throw new Error("ipc: no window for the caller");
	return win;
}

export function registerIpcHandlers(): void {
	ipcMain.handle(CHANNELS.externalOpen, (event, payload: unknown) => {
		senderWindow(event);
		const url = (payload as { url?: unknown } | null)?.url;
		if (typeof url !== "string") throw new Error("external open: url must be a string");
		return openExternal(url);
	});
	ipcMain.handle(CHANNELS.windowMinimize, (event) => senderWindow(event).minimize());
	ipcMain.handle(CHANNELS.windowToggleMaximize, (event) => {
		const win = senderWindow(event);
		if (win.isMaximized()) win.unmaximize();
		else win.maximize();
	});
	ipcMain.handle(CHANNELS.windowClose, (event) => senderWindow(event).close());
	ipcMain.handle(CHANNELS.windowIsMaximized, (event) => senderWindow(event).isMaximized());
	ipcMain.handle(CHANNELS.deepLinkGetCurrent, (event) =>
		drainColdStartUrls(senderWindow(event).webContents),
	);
}
