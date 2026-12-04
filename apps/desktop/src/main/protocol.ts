import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, net, protocol } from "electron";
import { resolveAppFile } from "./app-path";
import { buildAppCsp } from "./csp";

// app://localhost serves the embedded app from a stable origin: a standard, secure
// scheme gives it history routing, storage and OPFS, which file:// does not.
export const APP_ORIGIN = "app://localhost";

/** original://local/<name>: the book files in userData/originals, read by ranges (originals.ts). */
export const ORIGINAL_SCHEME = "original";

const DIST_DIR = path.join(app.getAppPath(), "dist");

const CSP = buildAppCsp({
	syncUrl: __SYNC_URL__,
	catalogUrl: __CATALOG_URL__,
	storageOrigin: __STORAGE_ORIGIN__,
});

// Before app.whenReady(). registerSchemesAsPrivileged can be called only once, so
// every scheme of the shell is in this one array.
export function registerPrivilegedSchemes(): void {
	protocol.registerSchemesAsPrivileged([
		{
			scheme: "app",
			privileges: {
				standard: true,
				secure: true,
				supportFetchAPI: true,
				// Cross-origin requests to the sync server; without it Chromium fails them
				// before they leave the app.
				corsEnabled: true,
				stream: true,
			},
		},
		{
			scheme: ORIGINAL_SCHEME,
			privileges: {
				standard: true,
				secure: true,
				supportFetchAPI: true,
				// The app's page reads it cross-origin; the handler answers only that origin.
				corsEnabled: true,
				stream: true,
			},
		},
	]);
}

export function installAppProtocolHandler(): void {
	protocol.handle("app", async (request) => {
		const { pathname } = new URL(request.url);
		const file =
			resolveAppFile(DIST_DIR, pathname, existsSync) ?? path.join(DIST_DIR, "index.html");
		const response = await net.fetch(pathToFileURL(file).toString());
		// On every file, not only HTML: a worker takes its policy from its own script's response.
		const headers = new Headers(response.headers);
		headers.set("Content-Security-Policy", CSP);
		headers.set("X-Content-Type-Options", "nosniff");
		return new Response(response.body, { status: response.status, headers });
	});
}
