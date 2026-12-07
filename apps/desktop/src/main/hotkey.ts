import { app, globalShortcut } from "electron";
import { type HotkeyStatus, SUGGESTED_TOGGLE_HOTKEY } from "../shared/ipc-contract";
import { hyprlandBindLine } from "./accelerator";
import { ownAppImage } from "./deep-link";
import { e2eHotkey } from "./e2e-hooks";
import { isHyprland } from "./window-frame";

export const TOGGLE_ARG = "--toggle";

/**
 * Electron reaches global keys on Wayland only through the desktop portal, and the
 * switch is read at startup: call before app ready.
 */
export function enableGlobalShortcutsPortal(): void {
	if (process.platform === "linux" && process.env.XDG_SESSION_TYPE === "wayland") {
		app.commandLine.appendSwitch("enable-features", "GlobalShortcutsPortal");
	}
}

const SHELL_SAFE = /^[A-Za-z0-9_\-+=.,/@:]+$/;

/** The command a desktop binds to show or hide Lesefluss, for sh -c. */
export function toggleCommand(appImage: string | null): string {
	if (!appImage) return `lesefluss ${TOGGLE_ARG}`;
	const quoted = SHELL_SAFE.test(appImage) ? appImage : `'${appImage.replaceAll("'", `'\\''`)}'`;
	return `${quoted} ${TOGGLE_ARG}`;
}

type Env = { platform: NodeJS.Platform; hyprland: boolean; command: string };

/** What Settings shows for a shortcut that registered (`registered`) or did not. */
export function hotkeyStatus(accelerator: string, registered: boolean, env: Env): HotkeyStatus {
	if (env.hyprland) {
		return {
			accelerator,
			state: accelerator ? "unsupported" : "off",
			bindLine: hyprlandBindLine(accelerator || SUGGESTED_TOGGLE_HOTKEY, env.command),
			bindTarget: "hyprland",
		};
	}
	if (!accelerator) return { accelerator, state: "off", bindLine: null, bindTarget: null };
	if (registered) return { accelerator, state: "works", bindLine: null, bindTarget: null };
	const desktopBind = env.platform === "linux";
	return {
		accelerator,
		state: "taken",
		bindLine: desktopBind ? env.command : null,
		bindTarget: desktopBind ? "desktop" : null,
	};
}

let current = "";
let registered = false;
let trigger: () => void = () => {};

function register(accelerator: string): boolean {
	const fake = e2eHotkey();
	if (fake) return fake.register(accelerator, trigger);
	try {
		const ok = globalShortcut.register(accelerator, trigger);
		if (!ok) console.warn(`hotkey: ${accelerator} is taken`);
		return ok;
	} catch (err) {
		console.warn("hotkey: could not register:", err);
		return false;
	}
}

function env(): Env {
	return {
		platform: process.platform,
		hyprland: isHyprland(process.env.XDG_CURRENT_DESKTOP),
		command: toggleCommand(ownAppImage(process.env, process.execPath, app.isPackaged)),
	};
}

/**
 * Binds the show-or-hide shortcut in place of the last one. Hyprland passes an app's
 * global keys only while one of its windows has focus, so there the app does not grab
 * and Settings offers a bind line instead; a bind plus a grab would toggle twice.
 */
export function setToggleHotkey(accelerator: string, onTrigger?: () => void): HotkeyStatus {
	if (onTrigger) trigger = onTrigger;
	const fake = e2eHotkey();
	if (current && registered) {
		if (fake) fake.unregister(current);
		else globalShortcut.unregister(current);
	}
	current = accelerator;
	registered = accelerator !== "" && !env().hyprland && register(accelerator);
	return toggleHotkeyStatus();
}

export function toggleHotkeyStatus(): HotkeyStatus {
	return hotkeyStatus(current, registered, env());
}
