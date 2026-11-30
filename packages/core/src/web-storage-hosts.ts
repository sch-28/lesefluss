/**
 * The S3 providers the web app may reach from the browser, by host suffix
 * (LESE-270.7). The web app's CSP lists exactly these in connect-src, and the
 * connection form refuses any other host: a self-hosted S3 or an OPDS server
 * is reached from the Android app only.
 */
export const WEB_S3_PROVIDERS = Object.freeze([
	{ name: "Cloudflare R2", suffix: "r2.cloudflarestorage.com" },
	{ name: "Backblaze B2", suffix: "backblazeb2.com" },
	{ name: "Wasabi", suffix: "wasabisys.com" },
	{ name: "AWS S3", suffix: "amazonaws.com" },
] as const);

/** The connect-src sources for `WEB_S3_PROVIDERS`: https only, any subdomain, never the bare suffix. */
export const WEB_S3_CONNECT_SRC: readonly string[] = WEB_S3_PROVIDERS.map(
	({ suffix }) => `https://*.${suffix}`,
);

/** The provider whose CSP source matches `host`, or null; a CSP host source matches no trailing dot. */
export function webS3ProviderOf(host: string): string | null {
	const name = host.toLowerCase();
	return WEB_S3_PROVIDERS.find(({ suffix }) => name.endsWith(`.${suffix}`))?.name ?? null;
}
