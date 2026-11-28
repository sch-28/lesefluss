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
