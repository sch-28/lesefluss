import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
	CHANNELS,
	type DbOp,
	decodeFrame,
	FRAME_ARG,
	type ImportedOriginal,
	type OriginalsCall,
	type OriginalsImportProgress,
	type UpdateCheckResult,
	type WindowFrame,
} from "../shared/ipc-contract";

// The app detects the desktop by this object (apps/capacitor/src/services/desktop)
// and reaches the shell only through it. Channel names stay in this file.

function frameFromArgs(): WindowFrame {
	return decodeFrame(
		process.argv.find((arg) => arg.startsWith(FRAME_ARG))?.slice(FRAME_ARG.length),
	);
}

const linkHandlers = new Set<(urls: string[]) => void>();

function linksOf(payload: unknown): string[] {
	return Array.isArray(payload)
		? payload.filter((url): url is string => typeof url === "string")
		: [];
}

ipcRenderer.on(CHANNELS.deepLinkUrl, (_event, payload: unknown) => {
	const urls = linksOf(payload);
	if (urls.length === 0) return;
	for (const handler of linkHandlers) handler(urls);
});

const importProgressHandlers = new Set<(progress: OriginalsImportProgress) => void>();

ipcRenderer.on(CHANNELS.originalsImportProgress, (_event, payload: OriginalsImportProgress) => {
	for (const handler of importProgressHandlers) handler(payload);
});

const originalsCall = (call: OriginalsCall) => ipcRenderer.invoke(CHANNELS.originals, call);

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
	/** Credentials, encrypted by the OS keyring in the main process (LESE-126.4). */
	secrets: {
		get(key: string): Promise<string | null> {
			return ipcRenderer.invoke(CHANNELS.secretsGet, { key });
		},
		/** Rejects with E_NO_KEYRING when the computer has no keyring to encrypt with. */
		set(key: string, value: string): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.secretsSet, { key, value });
		},
		remove(key: string): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.secretsRemove, { key });
		},
		clear(): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.secretsClear);
		},
	},
	/** The book files in userData/originals (LESE-126.6); read them over original://local/<name>. */
	originals: {
		has(name: string, size?: number): Promise<boolean> {
			return originalsCall({ op: "has", name, size });
		},
		size(name: string): Promise<number> {
			return originalsCall({ op: "size", name });
		},
		list(): Promise<{ name: string; modifiedAt: number }[]> {
			return originalsCall({ op: "list" });
		},
		remove(name: string): Promise<void> {
			return originalsCall({ op: "remove", name });
		},
		rename(from: string, to: string): Promise<void> {
			return originalsCall({ op: "rename", name: from, to });
		},
		/** A new empty part; append to it, then commit it under its name or abort it. */
		begin(): Promise<string> {
			return originalsCall({ op: "begin" });
		},
		append(part: string, bytes: Uint8Array): Promise<void> {
			return originalsCall({ op: "append", name: part, bytes });
		},
		commit(part: string, name: string): Promise<void> {
			return originalsCall({ op: "commit", name: part, to: name });
		},
		abort(part: string): Promise<void> {
			return originalsCall({ op: "abort", name: part });
		},
		freeBytes(): Promise<number | null> {
			return originalsCall({ op: "freeBytes" });
		},
		/**
		 * Copy a picked or dropped file into a new part, hashed on the way. Null when
		 * the File is not a file on disk (made by the page), which then goes by append.
		 * The path is looked up here, so the page never hands the shell a path.
		 */
		async importFile(file: File, id: string, maxBytes: number): Promise<ImportedOriginal | null> {
			const path = webUtils.getPathForFile(file);
			if (!path) return null;
			return ipcRenderer.invoke(CHANNELS.originalsImport, { path, id, maxBytes });
		},
		cancelImport(id: string): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.originalsImportCancel, { id });
		},
		onImportProgress(handler: (progress: OriginalsImportProgress) => void): () => void {
			importProgressHandlers.add(handler);
			return () => {
				importProgressHandlers.delete(handler);
			};
		},
		/** Save a stored file where the user picks in a save dialog. */
		exportFile(name: string, fileName: string): Promise<"exported" | "dismissed"> {
			return ipcRenderer.invoke(CHANNELS.originalsExport, { name, fileName });
		},
	},
	/** Updates from the GitHub releases (LESE-126.7); an AppImage installs only with a valid signature. */
	updater: {
		check(): Promise<UpdateCheckResult> {
			return ipcRenderer.invoke(CHANNELS.updaterCheck);
		},
		/** Rejects with E_UPDATE_SIGNATURE when the AppImage's signature is missing or wrong. */
		download(): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.updaterDownload);
		},
		/** Quits and starts the new version; only after a download that passed. */
		install(): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.updaterInstall);
		},
	},
	deepLink: {
		/** The links that started the app or arrived while it loaded; empty after the first call. */
		async getCurrent(): Promise<string[]> {
			return linksOf(await ipcRenderer.invoke(CHANNELS.deepLinkGetCurrent));
		},
		onOpenUrl(handler: (urls: string[]) => void): () => void {
			linkHandlers.add(handler);
			return () => {
				linkHandlers.delete(handler);
			};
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
