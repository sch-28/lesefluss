import { type BrowserWindow, type IpcMainEvent, ipcMain } from "electron";
import { CHANNELS } from "../shared/ipc-contract";
import { e2eRecordFlush, isE2E } from "./e2e-hooks";
import { senderWindow } from "./ipc";

// Longer than the page's own wait for the database to settle (3 s in
// apps/capacitor/src/services/db/index.ts), so a slow save still lands, short enough
// that a hung page never holds a quit for long.
export const FLUSH_TIMEOUT_MS = 4_000;

let nextId = 1;

/**
 * Asks the page to save the reading position it holds and waits for its answer, or
 * for the timeout. Resolves at once without a live page.
 */
export function requestFlush(
	win: BrowserWindow | null,
	reason: "quit" | "hide",
	timeoutMs = FLUSH_TIMEOUT_MS,
): Promise<void> {
	if (!win || win.isDestroyed() || win.webContents.isCrashed()) return Promise.resolve();
	const id = nextId++;
	const page = win.webContents;
	return new Promise((resolve) => {
		const finish = (outcome: string) => {
			clearTimeout(timer);
			ipcMain.removeListener(CHANNELS.flushDone, onDone);
			if (isE2E()) e2eRecordFlush(`${reason}:${outcome}`);
			resolve();
		};
		const onDone = (event: IpcMainEvent, payload: unknown) => {
			if (event.sender !== page || (payload as { id?: unknown } | null)?.id !== id) return;
			try {
				senderWindow(event);
			} catch {
				return;
			}
			finish("done");
		};
		const timer = setTimeout(() => finish("timeout"), timeoutMs);
		ipcMain.on(CHANNELS.flushDone, onDone);
		page.send(CHANNELS.flushRequest, { id });
	});
}
