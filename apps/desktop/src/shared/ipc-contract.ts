// Channel names and payload shapes shared by main and preload. The renderer never
// sees channel names: it talks to the bridge the preload exposes as
// window.__LESEFLUSS_DESKTOP__.

export const CHANNELS = {
	externalOpen: "external:open",
	windowMinimize: "window:minimize",
	windowToggleMaximize: "window:toggle-maximize",
	windowClose: "window:close",
	windowIsMaximized: "window:is-maximized",
	windowMaximizeChanged: "window:maximize-changed",
	windowBackground: "window:background",
	db: "db:call",
	deepLinkGetCurrent: "deep-link:get-current",
	deepLinkUrl: "deep-link:url",
	secretsGet: "secrets:get",
	secretsSet: "secrets:set",
	secretsRemove: "secrets:remove",
	secretsClear: "secrets:clear",
	originals: "originals:call",
	originalsImport: "originals:import",
	originalsImportCancel: "originals:import-cancel",
	originalsImportProgress: "originals:import-progress",
	originalsExport: "originals:export",
	updaterCheck: "updater:check",
	updaterDownload: "updater:download",
	updaterInstall: "updater:install",
	desktopSettingsGet: "desktop-settings:get",
	desktopSettingsSet: "desktop-settings:set",
	desktopStatus: "desktop:status",
	desktopAppMenuSet: "desktop:app-menu-set",
	flushRequest: "app:flush-request",
	flushDone: "app:flush-done",
	trayAction: "tray:action",
	trayContinueBook: "tray:continue-book",
	connectorsSave: "connectors:save",
	connectorsGet: "connectors:get",
	connectorsRemove: "connectors:remove",
	connectorsClear: "connectors:clear",
	connectorsOpen: "connectors:open",
	connectorsRead: "connectors:read",
	connectorsCancel: "connectors:cancel",
	connectorsWrite: "connectors:write",
	serialFetch: "serial:fetch",
	pairCall: "pair:call",
} as const;

/**
 * How the window is framed, fixed when it is created.
 * - frame "custom": no OS frame, the app draws its title bar (mockup B, LESE-126).
 * - frame "system": the desktop draws the frame ("Use the system title bar").
 * - controls "all": the app draws minimise, maximise and close.
 * - controls "close": a tiling desktop (Hyprland) ignores minimise and maximise.
 * - controls "native": Windows draws its own buttons over the bar (titleBarOverlay).
 */
export type WindowFrame =
	| { frame: "system" }
	| { frame: "custom"; controls: "all" | "close" | "native" };

/** Passed to the preload on its command line, so the first render already knows the frame. */
export const FRAME_ARG = "--lesefluss-frame=";

/** The app's version on the preload's command line; the web build has no version of its own. */
export const VERSION_ARG = "--lesefluss-version=";

export function encodeFrame(frame: WindowFrame): string {
	return frame.frame === "system" ? "system" : `custom:${frame.controls}`;
}

export function decodeFrame(value: string | undefined): WindowFrame {
	if (value === "custom:all" || value === "custom:close" || value === "custom:native") {
		return {
			frame: "custom",
			controls: value.slice("custom:".length) as "all" | "close" | "native",
		};
	}
	return { frame: "system" };
}

/** The operations of the app's DbDriver (apps/capacitor/src/services/db/driver/types.ts). */
export const DB_OPS = [
	"open",
	"close",
	"deleteDatabase",
	"run",
	"query",
	"execute",
	"begin",
	"commit",
	"rollback",
] as const;
export type DbOp = (typeof DB_OPS)[number];

/** The payload of CHANNELS.db: one DbDriver call. */
export type DbCall = { op: DbOp; sql?: string; params?: unknown[] };

export function isDbCall(value: unknown): value is DbCall {
	if (!value || typeof value !== "object") return false;
	const call = value as Partial<DbCall>;
	return (
		(DB_OPS as readonly string[]).includes(call.op as string) &&
		(call.sql === undefined || typeof call.sql === "string") &&
		(call.params === undefined || Array.isArray(call.params))
	);
}

/** The operations of the desktop originals store (LESE-126.6). */
export const ORIGINALS_OPS = [
	"has",
	"size",
	"list",
	"remove",
	"rename",
	"begin",
	"append",
	"commit",
	"abort",
	"freeBytes",
] as const;
export type OriginalsOp = (typeof ORIGINALS_OPS)[number];

/** The payload of CHANNELS.originals; which fields an op needs is checked in main. */
export type OriginalsCall = {
	op: OriginalsOp;
	name?: string;
	to?: string;
	size?: number;
	bytes?: Uint8Array;
};

export function isOriginalsCall(value: unknown): value is OriginalsCall {
	if (!value || typeof value !== "object") return false;
	const call = value as Partial<OriginalsCall>;
	return (
		(ORIGINALS_OPS as readonly string[]).includes(call.op as string) &&
		(call.name === undefined || typeof call.name === "string") &&
		(call.to === undefined || typeof call.to === "string") &&
		(call.size === undefined || Number.isSafeInteger(call.size)) &&
		(call.bytes === undefined || call.bytes instanceof Uint8Array)
	);
}

/** CHANNELS.originalsImport: the preload resolves `path` from a File the user picked or dropped. */
export type OriginalsImport = { path: string; id: string; maxBytes: number };

/** The result of CHANNELS.originalsImport. */
export type ImportedOriginal = { part: string; sha256: string; size: number };

/** CHANNELS.originalsImportProgress, sent to the page that started the import. */
export type OriginalsImportProgress = { id: string; bytes: number };

/**
 * The result of CHANNELS.updaterCheck: null when there is nothing to offer. "install"
 * updates in place (AppImage, Windows); "download" sends a deb user to the release page.
 */
export type UpdateCheckResult =
	| { version: string; action: "install" }
	| { version: string; action: "download"; url: string }
	| null;

/** In a CHANNELS.updaterDownload rejection when the AppImage's signature is missing or wrong. */
export const E_UPDATE_SIGNATURE = "E_UPDATE_SIGNATURE";

/** Settings › Desktop (LESE-126.8), kept in prefs.json beside the window state. */
export type DesktopSettings = {
	/** Closing the window keeps the app in the tray; only with a tray. */
	runInBackground: boolean;
	launchOnLogin: boolean;
	/** An Electron accelerator ("Control+Alt+L"); "" for no shortcut. */
	toggleHotkey: string;
	/** Read when the window is made, so a change takes effect after a restart. */
	useSystemTitleBar: boolean;
};

/** Only what the Hyprland bind line suggests; no shortcut is set until the user sets one. */
export const SUGGESTED_TOGGLE_HOTKEY = "Control+Alt+L";

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
	runInBackground: true,
	launchOnLogin: false,
	toggleHotkey: "",
	useSystemTitleBar: false,
};

/**
 * The show-or-hide shortcut. "unsupported": the desktop gives apps no global keys
 * (Hyprland), so the app does not try; "taken": registering it failed. `bindLine` is
 * what the user can bind in their own desktop instead, null where there is none.
 */
export type HotkeyStatus = {
	accelerator: string;
	state: "works" | "taken" | "unsupported" | "off";
	bindLine: string | null;
	bindTarget: "hyprland" | "desktop" | null;
};

/**
 * The result of CHANNELS.desktopStatus. `appMenu`: whether the AppImage's app menu
 * entry exists; null outside an AppImage, where there is none to manage.
 */
export type DesktopStatus = { tray: boolean; hotkey: HotkeyStatus; appMenu: boolean | null };

/** CHANNELS.trayAction: what the tray asks the page to open. */
export type TrayAction = "continue" | "settings";

/**
 * CHANNELS.connectorsOpen (LESE-126.9): one request to the user's storage. The
 * page names the connection and the URL; main checks the URL against that
 * connection and adds its keys, so the page never sends or holds credentials.
 */
export type ConnectorOpen = {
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

/** The answer to CHANNELS.connectorsOpen; the body follows by CHANNELS.connectorsRead. */
export type ConnectorHead = {
	status: number;
	contentType: string | null;
	contentLength: string | null;
	contentRange: string | null;
	location: string | null;
	hasBody: boolean;
};

/**
 * CHANNELS.connectorsWrite (LESE-397.1): one S3 write op on a saved
 * connection. Main builds the URL from the connection's bucket and folder and
 * signs it; `body` is the bytes of a putObject or uploadPart, or a range of a
 * stored original that main reads itself (LESE-397.3), null otherwise.
 */
export type ConnectorWriteCall = {
	connection: { id: string };
	op: unknown;
	body: Uint8Array | { original: { name: string; offset: number; length: number } } | null;
};

/** The answer to CHANNELS.connectorsWrite; `body` is at most 64 KB of the server's text, keys scrubbed. */
export type ConnectorWriteAnswer = { status: number; etag: string | null; body: string };

/**
 * CHANNELS.serialFetch (LESE-357): one page for the web-novel scrapers, fetched
 * by the main process. Only a scraper provider's host, and POST only for the
 * one form the scrapers send; main sets every header itself.
 */
export type SerialFetchCall = {
	url: string;
	method: "GET" | "POST";
	body?: string;
	contentType?: string;
};

/** The answer to CHANNELS.serialFetch, an error status included: the page tells a block from a page. */
export type SerialFetchResult = { status: number; html: string };
