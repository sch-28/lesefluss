import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { DesktopBridge } from "../../../capacitor/src/services/desktop/bridge";
import {
	CHANNELS,
	type ConnectorHead,
	type ConnectorOpen,
	type ConnectorWriteAnswer,
	type ConnectorWriteCall,
	type DbOp,
	type DesktopSettings,
	type DesktopStatus,
	decodeFrame,
	FRAME_ARG,
	type ImportedOriginal,
	type OriginalsCall,
	type OriginalsImportProgress,
	type SerialFetchCall,
	type SerialFetchResult,
	type TrayAction,
	type UpdateCheckResult,
	VERSION_ARG,
	type WindowFrame,
} from "../shared/ipc-contract";

// The app detects the desktop by this object (apps/capacitor/src/services/desktop)
// and reaches the shell only through it. Channel names stay in this file.

// biome-ignore lint/suspicious/noExplicitAny: each member's own signature types it in the bridge
function pairCall(op: string, args: unknown[]): Promise<any> {
	return ipcRenderer.invoke(CHANNELS.pairCall, { op, args });
}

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

const flushHandlers = new Set<() => Promise<void>>();

// Answered even with no handler (a page still loading), so a quit never waits on it.
ipcRenderer.on(CHANNELS.flushRequest, (_event, payload: unknown) => {
	const id = (payload as { id?: unknown } | null)?.id;
	if (typeof id !== "number") return;
	void Promise.allSettled([...flushHandlers].map((handler) => handler())).then(() =>
		ipcRenderer.send(CHANNELS.flushDone, { id }),
	);
});

const trayHandlers = new Set<(action: TrayAction) => void>();

ipcRenderer.on(CHANNELS.trayAction, (_event, action: unknown) => {
	if (action !== "continue" && action !== "settings") return;
	for (const handler of trayHandlers) handler(action);
});

const originalsCall = (call: OriginalsCall) => ipcRenderer.invoke(CHANNELS.originals, call);

const bridge = {
	isDesktop: true as const,
	platform: process.platform === "win32" ? ("windows" as const) : ("linux" as const),
	version: process.argv.find((arg) => arg.startsWith(VERSION_ARG))?.slice(VERSION_ARG.length) ?? "",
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
	/** The user's storage (LESE-126.9): main keeps each connection's keys and signs every request. */
	connectors: {
		/** Rejects with E_NO_KEYRING when the computer has no keyring to encrypt with. */
		save(id: string, config: unknown): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.connectorsSave, { id, config });
		},
		/** The connection without its keys or password; null when this computer has none. */
		get(id: string): Promise<unknown | null> {
			return ipcRenderer.invoke(CHANNELS.connectorsGet, { id });
		},
		remove(id: string): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.connectorsRemove, { id });
		},
		clear(): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.connectorsClear);
		},
		open(call: ConnectorOpen): Promise<ConnectorHead> {
			return ipcRenderer.invoke(CHANNELS.connectorsOpen, call);
		},
		read(stream: string): Promise<Uint8Array | null> {
			return ipcRenderer.invoke(CHANNELS.connectorsRead, { stream });
		},
		cancel(stream: string): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.connectorsCancel, { stream });
		},
		write(call: ConnectorWriteCall): Promise<ConnectorWriteAnswer> {
			return ipcRenderer.invoke(CHANNELS.connectorsWrite, call);
		},
	},
	/** Connecting another device (LESE-364): main runs the handshake and keeps the keys; the page holds handles. */
	pairing: {
		createInitiator: (...args) => pairCall("createInitiator", args),
		createResponder: (...args) => pairCall("createResponder", args),
		revealKey: (...args) => pairCall("revealKey", args),
		acceptReveal: (...args) => pairCall("acceptReveal", args),
		acceptProof: (...args) => pairCall("acceptProof", args),
		verifyInitiator: (...args) => pairCall("verifyInitiator", args),
		sealConfirm: (...args) => pairCall("sealConfirm", args),
		sealConnections: (...args) => pairCall("sealConnections", args),
		testWith: (...args) => pairCall("testWith", args),
		checkOwnKey: (...args) => pairCall("checkOwnKey", args),
		open: (...args) => pairCall("open", args),
		saveReceived: (...args) => pairCall("saveReceived", args),
		close: (...args) => pairCall("close", args),
	},
	/** The web-novel scrapers' pages, fetched by main from the providers' hosts only (LESE-357). */
	serial: {
		fetch(call: SerialFetchCall): Promise<SerialFetchResult> {
			return ipcRenderer.invoke(CHANNELS.serialFetch, call);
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
	/** Settings › Desktop (LESE-126.8). */
	settings: {
		get(): Promise<DesktopSettings> {
			return ipcRenderer.invoke(CHANNELS.desktopSettingsGet);
		},
		/** Rejects for a shortcut Lesefluss may not take; resolves with every setting. */
		set(patch: Partial<DesktopSettings>): Promise<DesktopSettings> {
			return ipcRenderer.invoke(CHANNELS.desktopSettingsSet, patch);
		},
		status(): Promise<DesktopStatus> {
			return ipcRenderer.invoke(CHANNELS.desktopStatus);
		},
		setAppMenu(enabled: boolean): Promise<boolean> {
			return ipcRenderer.invoke(CHANNELS.desktopAppMenuSet, enabled);
		},
	},
	tray: {
		/** The book the tray's Continue opens; null hides the item. */
		setContinueBook(title: string | null): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.trayContinueBook, { title });
		},
		onAction(handler: (action: TrayAction) => void): () => void {
			trayHandlers.add(handler);
			return () => {
				trayHandlers.delete(handler);
			};
		},
	},
	lifecycle: {
		/** Before a quit or a hide to the tray; the shell waits for the returned promise. */
		onFlushRequest(handler: () => Promise<void>): () => void {
			flushHandlers.add(handler);
			return () => {
				flushHandlers.delete(handler);
			};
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
		setBackground(color: string): Promise<void> {
			return ipcRenderer.invoke(CHANNELS.windowBackground, color);
		},
	},
} satisfies DesktopBridge & { isDesktop: true };

contextBridge.exposeInMainWorld("__LESEFLUSS_DESKTOP__", bridge);
