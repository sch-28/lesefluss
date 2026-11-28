import type { WindowFrame } from "../shared/ipc-contract";

/** Height of the app's own title bar, in CSS px; the renderer's bar must match. */
export const TITLE_BAR_HEIGHT = 32;

export function chooseWindowFrame(opts: {
	platform: NodeJS.Platform;
	desktop: string | undefined;
	useSystemTitleBar: boolean;
}): WindowFrame {
	if (opts.useSystemTitleBar) return { frame: "system" };
	if (opts.platform === "win32") return { frame: "custom", controls: "native" };
	// XDG_CURRENT_DESKTOP is a colon-separated list, e.g. "Hyprland" or "ubuntu:GNOME".
	const desktops = (opts.desktop ?? "").toLowerCase().split(":");
	if (desktops.includes("hyprland")) return { frame: "custom", controls: "close" };
	return { frame: "custom", controls: "all" };
}
