import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { app, type BrowserWindow, type WebContents } from "electron";
import { CHANNELS } from "../shared/ipc-contract";
import { scrubbedEnv } from "./appimage-env";
import { DEV_URL } from "./dev-env";
import {
	e2eRecordColdStart,
	e2eRecordDeepLinkDelivery,
	e2eRecordDeepLinkDrain,
	isE2E,
} from "./e2e-hooks";
import { isAppNavigation } from "./navigation";
import { APP_ORIGIN } from "./protocol";
import { getMainWindow } from "./window";

// lesefluss:// links, lifted from spielfluss (apps/desktop/src/main/deep-link.ts).
// Links that arrive before the page asked for them (the cold-start argv, or a
// second instance while the page loads) wait here until the app drains them with
// deep-link:get-current; later ones go to the page as deep-link:url.

export const SCHEME = "lesefluss";
const HANDLER_DESKTOP_FILE = "lesefluss-handler.desktop";
const DEV_HANDLER_DESKTOP_FILE = "lesefluss-dev-handler.desktop";

// Any program can start the app with any argv; nothing a link carries is worth
// holding a megabyte of it, or a queue without end.
export const MAX_URL_LENGTH = 4096;
export const MAX_PENDING = 16;

let pending: string[] = [];
// The page that drained the queue, or null while none has since the last load.
let drainedBy: WebContents | null = null;

/** lesefluss://toggle shows or hides the window; an action, never a link for the page. */
export function isToggleLink(arg: string): boolean {
	return /^lesefluss:\/\/toggle\/?$/i.test(arg);
}

export function extractDeepLinkUrls(argv: readonly string[]): string[] {
	// URI schemes are case-insensitive (RFC 3986 3.1).
	return argv
		.filter(
			(arg) =>
				arg.length <= MAX_URL_LENGTH &&
				arg.toLowerCase().startsWith(`${SCHEME}://`) &&
				!isToggleLink(arg),
		)
		.slice(0, MAX_PENDING);
}

/** A second `lesefluss --toggle` or `lesefluss lesefluss://toggle`. */
export function wantsToggle(argv: readonly string[], toggleArg: string): boolean {
	return argv.some((arg) => arg === toggleArg || isToggleLink(arg));
}

export type ThrottleBudget = { minIntervalMs: number; max: number; windowMs: number };

/**
 * Lifted from spielfluss. Any program can run `lesefluss --toggle` in a loop; the
 * interval stops a burst (and a held key's autorepeat), the window caps a slow loop
 * that stays just under it.
 */
export function createLinkThrottle(
	budget: ThrottleBudget,
	now: () => number = Date.now,
): () => boolean {
	let runs: number[] = [];
	return () => {
		const at = now();
		runs = runs.filter((t) => at - t < budget.windowMs);
		const last = runs.at(-1);
		if (last !== undefined && at - last < budget.minIntervalMs) return false;
		if (runs.length >= budget.max) return false;
		runs.push(at);
		return true;
	};
}

function enqueue(urls: readonly string[]): void {
	pending = [...pending, ...urls].slice(-MAX_PENDING);
}

export function queueColdStartUrls(argv: readonly string[]): void {
	const urls = extractDeepLinkUrls(argv);
	enqueue(urls);
	if (isE2E()) e2eRecordColdStart(urls);
}

/** Hands the waiting links to the page once; later links are sent to it. */
export function drainColdStartUrls(page: WebContents): string[] {
	drainedBy = page;
	const urls = pending;
	pending = [];
	if (isE2E()) e2eRecordDeepLinkDrain(urls);
	return urls;
}

function forgetDrain(page: WebContents): void {
	if (drainedBy === page) drainedBy = null;
}

/**
 * A page that reloads or crashes must ask again before it is sent links. A link to
 * another site also starts a navigation, before the guard blocks it and the page
 * stays: only the app's own pages count.
 */
export function watchForPageReload(win: BrowserWindow): void {
	const page = win.webContents;
	page.on("did-start-navigation", (event) => {
		if (!event.isMainFrame || event.isSameDocument) return;
		if (isAppNavigation(event.url, APP_ORIGIN, DEV_URL)) forgetDrain(page);
	});
	page.on("render-process-gone", () => forgetDrain(page));
}

export function deliverDeepLinks(urls: readonly string[]): void {
	if (urls.length === 0) return;
	const page = getMainWindow()?.webContents;
	// A send before the page asked would reach no subscriber, or no preload at all.
	if (page && page === drainedBy && !page.isDestroyed()) {
		page.send(CHANNELS.deepLinkUrl, urls);
		if (isE2E()) e2eRecordDeepLinkDelivery(urls);
	} else {
		enqueue(urls);
	}
}

// Registered on every start, so the last build started owns the scheme. An AppImage
// gets a .desktop handler that starts $APPIMAGE: setAsDefaultProtocolClient would
// register the mount point's binary, which is gone after exit.
export function registerDeepLinkScheme(): void {
	app.on("open-url", (event, url) => {
		event.preventDefault();
		deliverDeepLinks(extractDeepLinkUrls([url]));
	});

	const appImage = ownAppImage(process.env, process.execPath, app.isPackaged);
	if (process.platform === "linux" && appImage) {
		void writeLinuxSchemeHandler(HANDLER_DESKTOP_FILE, [appImage]);
		return;
	}
	if (process.platform === "linux" && !app.isPackaged) {
		// Own the scheme in dev so a link reaches this instance, not an installed AppImage.
		void writeLinuxSchemeHandler(DEV_HANDLER_DESKTOP_FILE, [process.execPath, app.getAppPath()]);
		return;
	}
	if (!app.isPackaged && process.platform === "win32" && process.argv[1]) {
		app.setAsDefaultProtocolClient(SCHEME, process.execPath, [path.resolve(process.argv[1])]);
		return;
	}
	app.setAsDefaultProtocolClient(SCHEME);
}

/**
 * The AppImage this process runs from, or null. APPIMAGE and APPDIR are inherited
 * by every child of any AppImage, so they count only when this binary sits in APPDIR.
 */
export function ownAppImage(
	env: NodeJS.ProcessEnv,
	execPath: string,
	isPackaged: boolean,
): string | null {
	const { APPIMAGE: appImage, APPDIR: appDir } = env;
	if (!isPackaged || !appImage || !appDir) return null;
	const inside = path.relative(appDir, execPath);
	return inside && !inside.startsWith("..") && !path.isAbsolute(inside) ? appImage : null;
}

// Desktop Entry spec, "The Exec key": an argument with a reserved character is
// double-quoted, and inside the quotes ", `, $ and \ take a backslash. The value
// is then a string, so each backslash is doubled once more. Quote only when needed:
// xdg-utils' generic xdg-open (Hyprland, i3) failed on a quoted Exec that worked unquoted.
const EXEC_SAFE_ARG = /^[A-Za-z0-9_\-+=.,/@:]+$/;

export function desktopExecArg(arg: string): string {
	const escaped = arg.replaceAll("%", "%%");
	if (EXEC_SAFE_ARG.test(escaped.replaceAll("%%", ""))) return escaped;
	const quoted = `"${escaped.replace(/["`$\\]/g, (c) => `\\${c}`)}"`;
	return quoted.replaceAll("\\", "\\\\");
}

/** null when an argument cannot be written into a single-line key. The link is always the lone %u. */
export function schemeHandlerEntry(execArgs: readonly string[]): string | null {
	if (execArgs.length === 0 || execArgs.some((arg) => /[\r\n]/.test(arg))) return null;
	return [
		"[Desktop Entry]",
		"Type=Application",
		"Name=Lesefluss",
		`Exec=${[...execArgs.map(desktopExecArg), "%u"].join(" ")}`,
		`MimeType=x-scheme-handler/${SCHEME};`,
		"NoDisplay=true",
		"Terminal=false",
		"",
	].join("\n");
}

export function applicationsDir(env: NodeJS.ProcessEnv, home: string): string {
	const dataHome = env.XDG_DATA_HOME;
	return path.join(
		dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(home, ".local", "share"),
		"applications",
	);
}

async function writeLinuxSchemeHandler(
	desktopFile: string,
	execArgs: readonly string[],
): Promise<void> {
	try {
		const content = schemeHandlerEntry(execArgs);
		if (!content) {
			console.warn("deep-link: executable path cannot be written to a .desktop file");
			return;
		}
		const dir = applicationsDir(process.env, os.homedir());
		await mkdir(dir, { recursive: true });
		await writeFile(path.join(dir, desktopFile), content, "utf8");
		await runOutsideAppImage("xdg-mime", ["default", desktopFile, `x-scheme-handler/${SCHEME}`]);
		// Some desktops pick the handler up without the cache refresh.
		await runOutsideAppImage("update-desktop-database", [dir]).catch(() => {});
	} catch (err) {
		console.warn("deep-link: scheme handler registration failed:", err);
	}
}

/** Runs a host program with the AppImage's own paths scrubbed from its environment. */
export function runOutsideAppImage(cmd: string, args: string[]): Promise<void> {
	return new Promise((resolve, reject) => {
		const appdir = process.env.APPDIR;
		const env = appdir ? scrubbedEnv(appdir, process.env) : process.env;
		const child = spawn(cmd, args, { env, stdio: "ignore" });
		child.on("error", reject);
		child.on("close", (code) =>
			code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`)),
		);
	});
}
