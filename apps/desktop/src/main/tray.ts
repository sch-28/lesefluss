import { execFile } from "node:child_process";
import { Menu, type MenuItemConstructorOptions, Tray } from "electron";
import { appIcon } from "./app-icon";
import { scrubbedEnv } from "./appimage-env";
import { e2eTray } from "./e2e-hooks";
import { isDesktop } from "./window-frame";

// Best effort on Linux: the icon needs a StatusNotifier host in the panel. Nothing
// depends on it: the shortcut, `lesefluss --toggle` and starting the app again
// always bring the window back.

const MAX_TITLE = 40;

/** A book title as one menu label: no control characters, short, & shown as itself. */
export function continueLabel(title: string): string {
	const clean = title
		.replace(/[\p{Cc}\p{Cf}]/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
	const short = clean.length > MAX_TITLE ? `${clean.slice(0, MAX_TITLE - 1).trimEnd()}…` : clean;
	return `Continue “${short.replaceAll("&", "&&")}”`;
}

export type TrayMenuItem =
	| { action: "toggle" | "continue" | "settings" | "quit"; label: string; accelerator?: string }
	| { action: "separator" };

export function trayMenuItems(opts: {
	isVisible: boolean;
	accelerator: string;
	continueTitle: string | null;
}): TrayMenuItem[] {
	return [
		{
			action: "toggle",
			label: opts.isVisible ? "Hide Lesefluss" : "Show Lesefluss",
			...(opts.accelerator ? { accelerator: opts.accelerator } : {}),
		},
		...(opts.continueTitle
			? [{ action: "continue" as const, label: continueLabel(opts.continueTitle) }]
			: []),
		{ action: "separator" },
		{ action: "settings", label: "Settings" },
		{ action: "separator" },
		{ action: "quit", label: "Quit Lesefluss" },
	];
}

/**
 * GNOME shows no tray icon without the AppIndicator extension, which owns the
 * StatusNotifierWatcher name; there closing the window has to quit. Other desktops
 * draw a tray or an XEmbed fallback, so they are taken at their word.
 */
export function isTrayAvailable(opts: {
	platform: NodeJS.Platform;
	desktop: string | undefined;
	hasWatcher: boolean | null;
}): boolean {
	if (opts.platform !== "linux") return true;
	return !isDesktop(opts.desktop, "gnome") || opts.hasWatcher === true;
}

const WATCHER_TIMEOUT_MS = 1_000;

/** Whether a StatusNotifier host is on the session bus; null when that cannot be told. */
export function hasStatusNotifierWatcher(): Promise<boolean | null> {
	const appdir = process.env.APPDIR;
	return new Promise((resolve) => {
		execFile(
			"dbus-send",
			[
				"--session",
				"--print-reply",
				"--dest=org.freedesktop.DBus",
				"/org/freedesktop/DBus",
				"org.freedesktop.DBus.NameHasOwner",
				"string:org.kde.StatusNotifierWatcher",
			],
			{ timeout: WATCHER_TIMEOUT_MS, env: appdir ? scrubbedEnv(appdir, process.env) : process.env },
			(err, stdout) => resolve(err ? null : /boolean true/.test(stdout)),
		);
	});
}

export async function detectTrayAvailable(): Promise<boolean> {
	const desktop = process.env.XDG_CURRENT_DESKTOP;
	const asksBus = process.platform === "linux" && isDesktop(desktop, "gnome");
	return isTrayAvailable({
		platform: process.platform,
		desktop,
		hasWatcher: asksBus ? await hasStatusNotifierWatcher() : null,
	});
}

export type TrayHandlers = Record<"toggle" | "continue" | "settings" | "quit", () => void>;

let tray: Tray | null = null;
let handlers: TrayHandlers | null = null;
let menuState = { isVisible: true, accelerator: "", continueTitle: null as string | null };

function render(): void {
	if (!handlers) return;
	const on = handlers;
	const items = trayMenuItems(menuState);
	const fake = e2eTray();
	if (fake) {
		fake.setMenu(
			items.flatMap((item) =>
				item.action === "separator" ? [] : [{ label: item.label, click: on[item.action] }],
			),
		);
		return;
	}
	if (!tray) return;
	const template: MenuItemConstructorOptions[] = items.map((item) =>
		item.action === "separator"
			? { type: "separator" }
			: {
					label: item.label,
					// Shown beside the item; the global shortcut does the work.
					accelerator: item.accelerator,
					registerAccelerator: false,
					click: on[item.action],
				},
	);
	tray.setContextMenu(Menu.buildFromTemplate(template));
}

/** False when the desktop shows no tray; closing the window then quits. */
export function createTray(on: TrayHandlers, available: boolean): boolean {
	handlers = on;
	const fake = e2eTray();
	if (fake) {
		if (!fake.available) return false;
		fake.onClick(on.toggle);
		render();
		return true;
	}
	if (!available) return false;
	try {
		tray = new Tray(appIcon());
	} catch (err) {
		console.warn("tray: unavailable on this desktop:", err);
		return false;
	}
	tray.setToolTip("Lesefluss");
	// Hosts that only ever open the menu get the same action from its first item.
	tray.on("click", () => on.toggle());
	render();
	return true;
}

export function updateTrayMenu(patch: Partial<typeof menuState>): void {
	menuState = { ...menuState, ...patch };
	render();
}
