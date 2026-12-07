import { SIGN_IN_PATH } from "./auth-rate-rules";
import { isUuid } from "./uuid";

const DEV_ORIGINS = ["http://localhost", "http://localhost:3001"];

const CHROME_EXTENSION_ORIGIN_ID = "[a-p]{32}";
const CHROME_REDIRECT_ID = CHROME_EXTENSION_ORIGIN_ID;
// Firefox internal origin uses the addon UUID; the identity redirect URI uses
// a SHA-1 hash of the addon ID, surfaced as 40 hex chars (no dashes).
const FIREFOX_EXTENSION_ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const FIREFOX_REDIRECT_HOST_HASH = "[0-9a-f]{40}";

const EXTENSION_ORIGIN_PATTERNS = [
	new RegExp(`^chrome-extension://${CHROME_EXTENSION_ORIGIN_ID}$`),
	new RegExp(`^moz-extension://${FIREFOX_EXTENSION_ID}$`),
];

const EXTENSION_REDIRECT_URI_PATTERNS = [
	new RegExp(`^https://${CHROME_REDIRECT_ID}\\.chromiumapp\\.org/?$`),
	new RegExp(`^https://${FIREFOX_REDIRECT_HOST_HASH}\\.extensions\\.allizom\\.org/?$`),
];

/** The desktop app's page origin (apps/desktop, LESE-126). */
export const DESKTOP_ORIGIN = "app://localhost";

export const AUTH_BASE_PATH = "/api/auth";

const PASSWORD_SIGN_IN_URL_PATH = `${AUTH_BASE_PATH}${SIGN_IN_PATH}`;

export const ALLOWED_ORIGINS: string[] = [
	"capacitor://localhost",
	"https://localhost",
	"lesefluss://",
	// CORS everywhere; trusted for auth only on the password sign-in (getTrustedAuthOrigins).
	DESKTOP_ORIGIN,
	...(process.env.NODE_ENV === "production" ? [] : DEV_ORIGINS),
	process.env.BETTER_AUTH_URL,
].filter(Boolean) as string[];

function configuredValues(name: string): string[] {
	return (process.env[name] ?? "")
		.split(",")
		.map((value) => value.trim().toLowerCase())
		.filter(Boolean);
}

function isProduction(): boolean {
	return process.env.NODE_ENV === "production";
}

// Firefox uses the addon UUID for the moz-extension origin and a SHA-1 hash of
// the addon ID for the identity redirect URI host. Both forms can be listed in
// LESEFLUSS_FIREFOX_EXTENSION_IDS; we route each to the allowlist that matches
// its shape.
const SHA1_RE = /^[0-9a-f]{40}$/;

function configuredExtensionOrigins(): Set<string> {
	const firefoxUuids = configuredValues("LESEFLUSS_FIREFOX_EXTENSION_IDS").filter((v) => isUuid(v));
	return new Set([
		...configuredValues("LESEFLUSS_CHROME_EXTENSION_IDS").map((id) => `chrome-extension://${id}`),
		...firefoxUuids.map((id) => `moz-extension://${id}`),
	]);
}

function configuredExtensionRedirectUris(): Set<string> {
	const firefoxRedirectHosts = configuredValues("LESEFLUSS_FIREFOX_EXTENSION_IDS").filter((v) =>
		SHA1_RE.test(v),
	);
	return new Set([
		...configuredValues("LESEFLUSS_CHROME_EXTENSION_IDS").map(
			(id) => `https://${id}.chromiumapp.org/`,
		),
		...firefoxRedirectHosts.map((host) => `https://${host}.extensions.allizom.org/`),
	]);
}

// better-auth checks redirect targets (redirectTo, callbackURL) against the
// same list as request origins, and matches a non-http entry by prefix: with
// `lesefluss://` listed, a reset link could carry its token to any app that
// registers the scheme. Custom app schemes stay CORS-only (the desktop's one
// sign-in request aside, isDesktopPasswordSignIn); the app's WebView origin is
// https://localhost.
const AUTH_ORIGINS = ALLOWED_ORIGINS.filter((origin) => /^https?:\/\//.test(origin));

export function getTrustedAuthOrigins(request?: Request): string[] {
	const origin = request?.headers.get("origin") ?? null;
	if (origin && isAllowedExtensionOrigin(origin)) return [...AUTH_ORIGINS, origin];
	if (request && isDesktopPasswordSignIn(request)) {
		return [...AUTH_ORIGINS, DESKTOP_ORIGIN];
	}
	return AUTH_ORIGINS;
}

/**
 * The one request the desktop origin is trusted on. On any other a trusted app:// entry would
 * pass as a redirect prefix (reset and verification links); on this one auth.ts's before hook
 * refuses every redirect target while this holds.
 */
export function isDesktopPasswordSignIn(request: Request): boolean {
	if (request.headers.get("origin") !== DESKTOP_ORIGIN || request.method !== "POST") return false;
	try {
		return new URL(request.url).pathname === PASSWORD_SIGN_IN_URL_PATH;
	} catch {
		return false;
	}
}

const ALLOWED_ORIGINS_SET = new Set(ALLOWED_ORIGINS);

export function isAllowedCorsOrigin(origin: string | null): origin is string {
	return !!origin && (ALLOWED_ORIGINS_SET.has(origin) || isAllowedExtensionOrigin(origin));
}

export function isAllowedExtensionOrigin(origin: string): boolean {
	if (configuredExtensionOrigins().has(origin.toLowerCase())) return true;
	return !isProduction() && EXTENSION_ORIGIN_PATTERNS.some((pattern) => pattern.test(origin));
}

export function isAllowedExtensionRedirectUri(redirectUri: string): boolean {
	const normalized = redirectUri.endsWith("/") ? redirectUri : `${redirectUri}/`;
	if (configuredExtensionRedirectUris().has(normalized.toLowerCase())) return true;
	return (
		!isProduction() && EXTENSION_REDIRECT_URI_PATTERNS.some((pattern) => pattern.test(redirectUri))
	);
}

function originOf(url: string | undefined): string | null {
	try {
		return url ? new URL(url).origin : null;
	} catch {
		return null;
	}
}

/** Origins the website itself is served from: the only pages that call server functions. */
export function getPublicWebOrigins(): string[] {
	const publicOrigin = originOf(process.env.BETTER_AUTH_URL);
	return [...(publicOrigin ? [publicOrigin] : []), ...(isProduction() ? [] : DEV_ORIGINS)];
}
