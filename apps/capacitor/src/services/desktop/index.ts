import type { DesktopBridge, WindowFrame } from "./bridge";
import { electronBridge } from "./electron-bridge";

export type {
	DesktopBridge,
	DesktopConnectorHead,
	DesktopConnectorOpen,
	DesktopConnectors,
	DesktopDb,
	DesktopDeepLink,
	DesktopLifecycle,
	DesktopOriginals,
	DesktopPairing,
	DesktopSecrets,
	DesktopSerial,
	DesktopSettings,
	DesktopSettingsApi,
	DesktopTray,
	DesktopUpdater,
	HotkeyStatus,
	WindowControls,
	WindowFrame,
} from "./bridge";

/** The desktop app's preload exposes the bridge object (apps/desktop), never a flag. */
export const HAS_DESKTOP_BRIDGE =
	typeof window !== "undefined" && "__LESEFLUSS_DESKTOP__" in window;

/** The shell's bridge in the desktop app, null everywhere else. */
export function getDesktopBridge(): DesktopBridge | null {
	return HAS_DESKTOP_BRIDGE ? electronBridge() : null;
}

/** Whether the app draws the window's title bar (mockup B), and which buttons. */
export function customFrame(): Extract<WindowFrame, { frame: "custom" }> | null {
	const frame = getDesktopBridge()?.window.frame;
	return frame?.frame === "custom" ? frame : null;
}
