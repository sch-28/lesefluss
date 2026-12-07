import { spawn } from "node:child_process";
import { shell } from "electron";
import { isAllowedExternalUrl, scrubbedEnv } from "./appimage-env";
import { e2eRecordExternalOpen, isE2E } from "./e2e-hooks";

/** Opens a web or mail link in the user's own apps; on Linux through xdg-open with the AppImage env scrubbed. */
export async function openExternal(url: string): Promise<void> {
	if (!isAllowedExternalUrl(url)) throw new Error(`refusing to open non-web url: ${url}`);
	if (isE2E()) {
		e2eRecordExternalOpen(url);
		return;
	}
	if (process.platform === "linux") return xdgOpen(url);
	await shell.openExternal(url);
}

function xdgOpen(url: string): Promise<void> {
	const appdir = process.env.APPDIR;
	const env = appdir ? scrubbedEnv(appdir, process.env) : process.env;
	return new Promise((resolve, reject) => {
		// xdg-open returns once the handler started, so a failed launch rejects here.
		const child = spawn("xdg-open", [url], { env, stdio: ["ignore", "ignore", "pipe"] });
		let stderr = "";
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		child.on("error", (err) => reject(new Error(`could not run xdg-open: ${err.message}`)));
		// Not "close": a browser xdg-open starts inherits the stderr pipe and holds it until it quits.
		child.on("exit", (code, signal) => {
			child.stderr.removeAllListeners("data");
			child.stderr.resume();
			if (code === 0) return resolve();
			const exit = code === null ? (signal ?? "signal") : String(code);
			reject(
				new Error(`xdg-open failed (exit ${exit})${stderr.trim() ? `: ${stderr.trim()}` : ""}`),
			);
		});
	});
}
