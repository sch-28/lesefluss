import type { BrowserWindow } from "electron";

// LESEFLUSS_DEBUG=1 pipes the renderer console and failed requests to stdout: in a
// packaged build DevTools is out of reach, and a renderer "Failed to fetch" hides
// whether CORS, DNS or the network refused it.
export const DEBUG_ENABLED = process.env.LESEFLUSS_DEBUG === "1";

export function attachDebugLogging(win: BrowserWindow): void {
	if (!DEBUG_ENABLED) return;
	win.webContents.openDevTools({ mode: "detach" });
	win.webContents.on("console-message", (details) => {
		console.log(
			`[renderer:${details.level}] ${details.message} (${details.sourceId}:${details.lineNumber})`,
		);
	});
	win.webContents.session.webRequest.onErrorOccurred((details) => {
		if (details.resourceType === "image" || details.resourceType === "font") return;
		console.log(`[net error] ${details.method} ${details.url} -> ${details.error}`);
	});
}
