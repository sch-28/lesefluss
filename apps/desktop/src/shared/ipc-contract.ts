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
	db: "db:call",
	deepLinkGetCurrent: "deep-link:get-current",
	deepLinkUrl: "deep-link:url",
	secretsGet: "secrets:get",
	secretsSet: "secrets:set",
	secretsRemove: "secrets:remove",
	secretsClear: "secrets:clear",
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
