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
	if (isHyprland(opts.desktop)) return { frame: "custom", controls: "close" };
	return { frame: "custom", controls: "all" };
}

// XDG_CURRENT_DESKTOP is a colon-separated list, e.g. "Hyprland" or "ubuntu:GNOME".
export function isDesktop(xdgCurrentDesktop: string | undefined, name: string): boolean {
	return (xdgCurrentDesktop ?? "").toLowerCase().split(":").includes(name);
}

export function isHyprland(xdgCurrentDesktop: string | undefined): boolean {
	return isDesktop(xdgCurrentDesktop, "hyprland");
}
