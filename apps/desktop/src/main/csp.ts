// The policy app:// sends, based on the website's /app policy (apps/web/vite.config.ts):
// - the sync server is listed, since it is cross-origin here (same-origin on the web);
// - blob: workers and media, which the app creates from its own data;
// - no Umami or Sentry: the app uses neither.
// Connector hosts never go in: the renderer reaches them over IPC (LESE-126.9).

export type CspOrigins = { syncUrl: string; catalogUrl: string };

function originOf(url: string): string | null {
	try {
		const origin = new URL(url).origin;
		return origin === "null" ? null : origin;
	} catch {
		return null;
	}
}

export function buildAppCsp({ syncUrl, catalogUrl }: CspOrigins): string {
	const sync = originOf(syncUrl);
	const catalog = originOf(catalogUrl);
	const remote = (...hosts: (string | null)[]) =>
		hosts
			.filter((host): host is string => host !== null)
			.map((host) => ` ${host}`)
			.join("");
	return [
		"default-src 'self'",
		// SQLite WASM needs wasm-unsafe-eval; the sql.js fallback needs unsafe-eval.
		"script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'",
		"style-src 'self' 'unsafe-inline'",
		`img-src 'self' data: blob:${remote(sync, catalog)}`,
		"font-src 'self' data:",
		`media-src 'self' blob:${remote(sync)}`,
		// Synced book images move through presigned URLs on the R2 bucket's own host.
		// original: is the book files on this computer, read by ranges (LESE-126.6).
		`connect-src 'self' original:${remote(sync, catalog)} https://*.r2.cloudflarestorage.com`,
		"worker-src 'self' blob:",
		"frame-src 'self' blob:",
		"object-src 'none'",
		"frame-ancestors 'none'",
		"base-uri 'self'",
		"form-action 'self'",
	].join("; ");
}
