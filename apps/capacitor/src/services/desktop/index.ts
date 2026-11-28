import { IS_DESKTOP } from "../../utils/platform";
import type { DesktopBridge, WindowFrame } from "./bridge";
import { electronBridge } from "./electron-bridge";

export type { DesktopBridge, WindowControls, WindowFrame } from "./bridge";

/** The shell's bridge in the desktop app, null everywhere else. */
export function getDesktopBridge(): DesktopBridge | null {
	return IS_DESKTOP ? electronBridge() : null;
}

/** Whether the app draws the window's title bar (mockup B), and which buttons. */
export function customFrame(): Extract<WindowFrame, { frame: "custom" }> | null {
	const frame = getDesktopBridge()?.window.frame;
	return frame?.frame === "custom" ? frame : null;
}
