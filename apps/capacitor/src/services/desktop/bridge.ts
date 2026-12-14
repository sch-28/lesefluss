// What the app may ask of the desktop shell. One implementation per shell lives
// beside this file; code outside it goes through getDesktopBridge() in ./index.ts.

import type { PairEngine } from "@lesefluss/core/pairing";

/** Mirrors WindowFrame in apps/desktop/src/shared/ipc-contract.ts. */
export type WindowFrame =
	| { frame: "system" }
	| { frame: "custom"; controls: "all" | "close" | "native" };

export type WindowControls = {
	frame: WindowFrame;
	minimize(): Promise<void>;
	toggleMaximize(): Promise<void>;
	close(): Promise<void>;
	isMaximized(): Promise<boolean>;
	onMaximizeChange(handler: (isMaximized: boolean) => void): () => void;
	/** The page's background (`#rrggbb`); the window opens in it next time. Absent from a preload older than LESE-298.1. */
	setBackground?(color: string): Promise<void>;
};

/** One call per DbDriver method; runs in the main process's database worker (LESE-126.2). */
export type DesktopDb = {
	call(
		op: string,
		sql?: string,
		params?: unknown[],
	): Promise<Record<string, unknown>[] | undefined>;
};

/** lesefluss:// links handed to the app by the shell (LESE-126.3). */
/**
 * Subscribe with onOpenUrl before the first getCurrent: the shell holds links until
 * getCurrent, then sends each later one to the subscribers there are.
 */
export type DesktopDeepLink = {
	/** The links that started the app or arrived while it loaded; empty after the first call. */
	getCurrent(): Promise<string[]>;
	onOpenUrl(handler: (urls: string[]) => void): () => void;
};

/** Credentials, encrypted by the OS keyring in the main process (LESE-126.4). */
export type DesktopSecrets = {
	get(key: string): Promise<string | null>;
	/** Rejects with an error naming E_NO_KEYRING when the computer has no keyring. */
	set(key: string, value: string): Promise<void>;
	remove(key: string): Promise<void>;
	clear(): Promise<void>;
};

/** The book files in the main process's userData/originals (LESE-126.6). */
export type DesktopOriginals = {
	has(name: string, size?: number): Promise<boolean>;
	size(name: string): Promise<number>;
	list(): Promise<{ name: string; modifiedAt: number }[]>;
	remove(name: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	/** A new empty part's name; append to it, then commit it under a store name or abort it. */
	begin(): Promise<string>;
	append(part: string, bytes: Uint8Array): Promise<void>;
	commit(part: string, name: string): Promise<void>;
	abort(part: string): Promise<void>;
	freeBytes(): Promise<number | null>;
	/**
	 * A picked or dropped file copied into a new part and hashed in one pass. Null
	 * when the File is not on disk; rejects naming CANCELLED, FILE_TOO_LARGE,
	 * STORAGE_FULL or FILE_READ_FAILED.
	 */
	importFile(
		file: File,
		id: string,
		maxBytes: number,
	): Promise<{ part: string; sha256: string; size: number } | null>;
	cancelImport(id: string): Promise<void>;
	onImportProgress(handler: (progress: { id: string; bytes: number }) => void): () => void;
	/** Saves a stored file where the user picks in a save dialog. */
	exportFile(name: string, fileName: string): Promise<"exported" | "dismissed">;
};

/** Updates from the GitHub releases (LESE-126.7); the main process checks and verifies. */
export type DesktopUpdater = {
	/** "install" updates in place; "download" (a deb) opens the release page. Null: nothing new. */
	check(): Promise<
		| { version: string; action: "install" }
		| { version: string; action: "download"; url: string }
		| null
	>;
	/** Rejects naming E_UPDATE_SIGNATURE when the update could not be verified. */
	download(): Promise<void>;
	/** Quits and starts the new version; only after a download that passed. */
	install(): Promise<void>;
};

/** Mirrors DesktopSettings in apps/desktop/src/shared/ipc-contract.ts (Settings › Desktop, LESE-126.8). */
export type DesktopSettings = {
	runInBackground: boolean;
	launchOnLogin: boolean;
	/** An Electron accelerator ("Control+Alt+L"); "" for no shortcut. */
	toggleHotkey: string;
	/** Takes effect after a restart. */
	useSystemTitleBar: boolean;
};

/** Mirrors HotkeyStatus in apps/desktop/src/shared/ipc-contract.ts. */
export type HotkeyStatus = {
	accelerator: string;
	state: "works" | "taken" | "unsupported" | "off";
	/** What the user can bind in their own desktop instead; null where there is none. */
	bindLine: string | null;
	bindTarget: "hyprland" | "desktop" | null;
};

export type DesktopSettingsApi = {
	get(): Promise<DesktopSettings>;
	/** Rejects for a shortcut Lesefluss may not take; resolves with every setting. */
	set(patch: Partial<DesktopSettings>): Promise<DesktopSettings>;
	/**
	 * `tray` false: the desktop shows no tray, so closing the window quits. `appMenu`:
	 * whether the AppImage's app menu entry exists; null outside an AppImage.
	 */
	status(): Promise<{ tray: boolean; hotkey: HotkeyStatus; appMenu: boolean | null }>;
	/** Adds or removes the AppImage's app menu entry; resolves with whether it exists now. */
	setAppMenu(enabled: boolean): Promise<boolean>;
};

export type DesktopTray = {
	/** The book the tray's Continue item opens; null hides the item. */
	setContinueBook(title: string | null): Promise<void>;
	onAction(handler: (action: "continue" | "settings") => void): () => void;
};

export type DesktopLifecycle = {
	/** Before a quit or a hide to the tray; the shell waits (a few seconds at most) for the promise. */
	onFlushRequest(handler: () => Promise<void>): () => void;
};

/** Mirrors ConnectorOpen in apps/desktop/src/shared/ipc-contract.ts. */
export type DesktopConnectorOpen = {
	/** Chosen by the page, so a cancel can reach the request before it is answered. */
	stream: string;
	/** A saved connection by id, or the draft a connection test runs on. */
	connection: { id: string } | { draft: unknown };
	url: string;
	method: "GET" | "HEAD";
	/** Sets how many bytes `maxBytes` may be: a listing, a range or page, or a whole file. */
	kind: "text" | "bytes" | "file";
	accept: string | null;
	range: { offset: number; length: number } | null;
	maxBytes: number;
};

/** The answer's head; its body, when it has one, is read with `read`. */
export type DesktopConnectorHead = {
	status: number;
	contentType: string | null;
	contentLength: string | null;
	contentRange: string | null;
	location: string | null;
	hasBody: boolean;
};

/**
 * The user's storage, reached from the main process (LESE-126.9). Main keeps
 * each connection's keys in the keyring and signs every request itself; the
 * page sees a connection without its credentials. Errors name E_NO_KEYRING,
 * E_CONNECTOR_CONFIG, E_CONNECTOR_REFUSED, E_CONNECTOR_NETWORK or E_KEY_TEST_LIMIT.
 */
export type DesktopConnectors = {
	save(id: string, config: unknown): Promise<void>;
	/** The connection without its keys or password; null when this computer has none. */
	get(id: string): Promise<unknown | null>;
	remove(id: string): Promise<void>;
	clear(): Promise<void>;
	open(call: DesktopConnectorOpen): Promise<DesktopConnectorHead>;
	/** The next chunk of the body, null at its end. Main reads on only when asked. */
	read(stream: string): Promise<Uint8Array | null>;
	cancel(stream: string): Promise<void>;
	/** One S3 write op (LESE-397.1); main builds and signs it. Absent from a preload older than LESE-397.1. */
	write?(call: DesktopConnectorWriteCall): Promise<DesktopConnectorWriteAnswer>;
};

/** Mirrors ConnectorWriteCall in apps/desktop/src/shared/ipc-contract.ts. */
export type DesktopConnectorWriteCall = {
	connection: { id: string };
	op: unknown;
	body: Uint8Array | { original: { name: string; offset: number; length: number } } | null;
};

export type DesktopConnectorWriteAnswer = { status: number; etag: string | null; body: string };

/** Mirrors SerialFetchCall in apps/desktop/src/shared/ipc-contract.ts. */
export type DesktopSerialFetchCall = {
	url: string;
	method: "GET" | "POST";
	body?: string;
	contentType?: string;
};

/**
 * The web-novel scrapers' pages, fetched by the main process (LESE-357): only
 * the providers' hosts, no CORS. Resolves with an error status too; rejects
 * naming E_SERIAL_REFUSED, E_SERIAL_NETWORK, E_SERIAL_TOO_LARGE,
 * E_SERIAL_UNSUPPORTED or E_SERIAL_BUSY.
 */
export type DesktopSerial = {
	fetch(call: DesktopSerialFetchCall): Promise<{ status: number; html: string }>;
};

/**
 * Pairing with another device (LESE-364), run by the main process: the keys of
 * the handshake and of every connection sent or received stay there, and main
 * asks with its own dialog before it sends anything.
 */
type Bridged<K extends keyof PairEngine> = (
	...args: Parameters<PairEngine[K]>
) => Promise<Awaited<ReturnType<PairEngine[K]>>>;

export type DesktopPairing = {
	[K in Exclude<keyof PairEngine, "testWith" | "checkOwnKey">]: Bridged<K>;
} & {
	/** Absent from a preload older than LESE-368.3. */
	testWith?: Bridged<"testWith">;
	/** Absent from a preload older than LESE-377. */
	checkOwnKey?: Bridged<"checkOwnKey">;
};

export type DesktopBridge = {
	platform: "linux" | "windows";
	/** The shell's own version (App.getInfo has none on the web platform); absent from an older preload. */
	version?: string;
	db: DesktopDb;
	secrets: DesktopSecrets;
	deepLink: DesktopDeepLink;
	originals: DesktopOriginals;
	connectors: DesktopConnectors;
	serial: DesktopSerial;
	/** Absent from a preload older than LESE-364. */
	pairing?: DesktopPairing;
	updater: DesktopUpdater;
	settings: DesktopSettingsApi;
	tray: DesktopTray;
	lifecycle: DesktopLifecycle;
	openExternal(url: string): Promise<void>;
	window: WindowControls;
};
