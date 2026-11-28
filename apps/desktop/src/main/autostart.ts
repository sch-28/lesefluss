import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { desktopExecArg, ownAppImage } from "./deep-link";

// Start on login, lifted from spielfluss (apps/desktop/src/main/autostart.ts). Electron's
// setLoginItemSettings does nothing on Linux, so there it is the XDG autostart entry.

const AUTOSTART_FILE = "lesefluss.desktop";
export const HIDDEN_ARG = "--hidden";

/** Started by the login entry: the app stays in the tray instead of opening at login. */
export function wasStartedHidden(argv: readonly string[]): boolean {
	return argv.includes(HIDDEN_ARG);
}

export function autostartDir(env: NodeJS.ProcessEnv, home: string): string {
	const configHome = env.XDG_CONFIG_HOME;
	return path.join(
		configHome && path.isAbsolute(configHome) ? configHome : path.join(home, ".config"),
		"autostart",
	);
}

/** null when an argument cannot be written into a single-line key. */
export function autostartEntry(execArgs: readonly string[]): string | null {
	if (execArgs.length === 0 || execArgs.some((arg) => /[\r\n]/.test(arg))) return null;
	return [
		"[Desktop Entry]",
		"Type=Application",
		"Name=Lesefluss",
		`Exec=${[...execArgs, HIDDEN_ARG].map(desktopExecArg).join(" ")}`,
		"Terminal=false",
		"X-GNOME-Autostart-enabled=true",
		"",
	].join("\n");
}

// An AppImage's own path, not the mount point in execPath, which is gone after exit.
function execArgs(): string[] {
	const appImage = ownAppImage(process.env, process.execPath, app.isPackaged);
	if (appImage) return [appImage];
	return app.isPackaged ? [process.execPath] : [process.execPath, app.getAppPath()];
}

/** Rejects when the entry cannot be written, so the setting never reports what is not so. */
export async function applyLaunchOnLogin(enabled: boolean): Promise<void> {
	if (process.platform !== "linux") {
		app.setLoginItemSettings({ openAtLogin: enabled, args: [HIDDEN_ARG] });
		return;
	}
	const dir = autostartDir(process.env, os.homedir());
	const file = path.join(dir, AUTOSTART_FILE);
	if (!enabled) {
		await rm(file, { force: true });
		return;
	}
	const content = autostartEntry(execArgs());
	if (!content) throw new Error("autostart: the app's path cannot be written to a .desktop file");
	await mkdir(dir, { recursive: true });
	await writeFile(file, content, "utf8");
}
