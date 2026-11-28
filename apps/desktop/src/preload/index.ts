import { contextBridge, ipcRenderer } from "electron";
import {
	CHANNELS,
	type DbOp,
	decodeFrame,
	FRAME_ARG,
	type WindowFrame,
} from "../shared/ipc-contract";

// The app detects the desktop by this object (apps/capacitor/src/services/desktop)
// and reaches the shell only through it. Channel names stay in this file.

function frameFromArgs(): WindowFrame {
	return decodeFrame(
		process.argv.find((arg) => arg.startsWith(FRAME_ARG))?.slice(FRAME_ARG.length),
	);
}

const bridge = {
	isDesktop: true as const,
	platform: process.platform === "win32" ? ("windows" as const) : ("linux" as const),
	openExternal(url: string): Promise<void> {
		return ipcRenderer.invoke(CHANNELS.externalOpen, { url });
	},
	/** The app's database in the main process (LESE-126.2); one call per DbDriver method. */
	db: {
		call(
			op: DbOp,
			sql?: string,
			params?: unknown[],
		): Promise<Record<string, unknown>[] | undefined> {
			return ipcRenderer.invoke(CHANNELS.db, { op, sql, params });
		},
	},
	window: {
		frame: frameFromArgs(),
		minimize(): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.windowMinimize);
		},
		toggleMaximize(): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.windowToggleMaximize);
		},
		close(): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.windowClose);
		},
		isMaximized(): Promise<boolean> {
			return ipcRenderer.invoke(CHANNELS.windowIsMaximized);
		},
		onMaximizeChange(handler: (isMaximized: boolean) => void): () => void {
			const listener = (_event: unknown, isMaximized: boolean) => handler(isMaximized);
			ipcRenderer.on(CHANNELS.windowMaximizeChanged, listener);
			return () => ipcRenderer.removeListener(CHANNELS.windowMaximizeChanged, listener);
		},
	},
};

contextBridge.exposeInMainWorld("__LESEFLUSS_DESKTOP__", bridge);
