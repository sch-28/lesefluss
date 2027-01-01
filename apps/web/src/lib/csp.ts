// By path: vite.config.ts imports this file, and Vite leaves a workspace package to Node, which loads no .ts.
import { EXPORT_FONT_SOURCE } from "../../../../packages/core/src/export-fonts";
import { OPEN_LIBRARY_CONNECT_SRC } from "../../../../packages/core/src/open-library";
import { WEB_S3_CONNECT_SRC } from "../../../../packages/core/src/web-storage-hosts";
import { WIKIPEDIA_SUMMARY_SOURCE } from "../../../../packages/core/src/wikipedia";
import { storageOriginFromEnv } from "./storage/s3-config";

export type CspOrigins = {
	umamiUrl: string;
	betterAuthUrl: string;
	catalogUrl: string;
	sentryOrigin: string;
	/** The server's object store as presigned URLs name it (`storageOrigin`); empty when none is configured. */
	storageOrigin: string;
};

/** The build env's origins; `storageEnvIncomplete` when some S3_* or R2_* name is set but names no store. */
export function cspOriginsFromEnv(env: Record<string, string | undefined>): {
	origins: CspOrigins;
	storageEnvIncomplete: boolean;
} {
	const sentryDsn = env.VITE_SENTRY_DSN || env.SENTRY_DSN || "";
	let sentryOrigin = "";
	try {
		sentryOrigin = sentryDsn ? new URL(sentryDsn).origin : "";
	} catch {
		sentryOrigin = "";
	}
	const storageOrigin = storageOriginFromEnv(env);
	return {
		origins: {
			umamiUrl: env.UMAMI_URL ?? "",
			betterAuthUrl: env.BETTER_AUTH_URL ?? "",
			catalogUrl: env.CATALOG_URL || "https://catalog.lesefluss.app",
			sentryOrigin,
			storageOrigin,
		},
		storageEnvIncomplete:
			!storageOrigin && Object.keys(env).some((name) => /^(S3|R2)_/.test(name) && env[name]),
	};
}

// BETTER_AUTH_URL is same-origin in prod (covered by 'self') but differs in dev
// (e.g. http://localhost:3000 while the page is loaded from another host) - listing
// it keeps auth calls allowed in both environments.
// The website's server-rendered pages carry inline scripts; /app runs none
// (its boot scripts are files), so its policy drops 'unsafe-inline'. /app needs
// wasm-unsafe-eval for SQLite WASM (its database worker gets the same header)
// and unsafe-eval for the sql.js fallback. The book importer styles each EPUB
// section in a blob: frame, which carries its own stricter policy. Reader word
// lookups go to the catalog origin, which is already in connect-src below, and
// to Wikipedia's summary path (/app only), as do book details to Open Library.
function buildCsp(
	origins: CspOrigins,
	scriptSrc: string,
	connectExtra: readonly string[] = [],
	extraDirectives: string[] = [],
) {
	const { umamiUrl, betterAuthUrl, catalogUrl, sentryOrigin } = origins;
	const connectSrc = ["'self'", umamiUrl, betterAuthUrl, catalogUrl, sentryOrigin, ...connectExtra];
	return [
		"default-src 'self'",
		`script-src 'self'${scriptSrc}${umamiUrl ? ` ${umamiUrl}` : ""}`,
		"style-src 'self' 'unsafe-inline'",
		`img-src 'self' data: blob:${catalogUrl ? ` ${catalogUrl}` : ""}`,
		"font-src 'self' data:",
		"media-src 'self'",
		`connect-src ${connectSrc.filter(Boolean).join(" ")}`,
		"frame-ancestors 'none'",
		"base-uri 'self'",
		"form-action 'self'",
		...extraDirectives,
	].join("; ");
}

export const siteCsp = (origins: CspOrigins) => buildCsp(origins, " 'unsafe-inline'");

/**
 * Synced book images and original files move through presigned URLs on the
 * server's object store, and the user's own S3 storage is read straight from
 * the browser: only that store and the fixed providers, never `https:` as a
 * whole (LESE-270.7, LESE-353).
 */
export const appCsp = (origins: CspOrigins) =>
	buildCsp(
		origins,
		" 'wasm-unsafe-eval' 'unsafe-eval'",
		[
			origins.storageOrigin,
			...WEB_S3_CONNECT_SRC,
			EXPORT_FONT_SOURCE,
			WIKIPEDIA_SUMMARY_SOURCE,
			...OPEN_LIBRARY_CONNECT_SRC,
		],
		["worker-src 'self'", "frame-src 'self' blob:", "object-src 'none'"],
	);
