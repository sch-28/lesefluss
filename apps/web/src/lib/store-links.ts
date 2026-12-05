import { parsePairFragment } from "@lesefluss/core/pairing";

export const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=app.lesefluss";

/**
 * Opens the invite in the installed app, or the Play Store listing without it. Works
 * where the https App Link is not verified, because the intent names the package.
 * Keep in sync with the claimed paths in docs/deep-links.md.
 */
export function appInviteIntentUrl(token: string): string {
	const fallback = encodeURIComponent(PLAY_STORE_URL);
	return `intent://lesefluss.app/invite/${encodeURIComponent(token)}#Intent;scheme=https;package=app.lesefluss;S.browser_fallback_url=${fallback};end`;
}

/**
 * The App Link hand-over as a tap, for a browser that kept the link instead of
 * opening the app (no Auth Tab, LESE-272). The intent names the package, so only
 * the installed Lesefluss app can take the code; it carries the fragment's
 * params in the query, since an intent URL has no fragment of its own.
 */
export function appAuthCallbackIntentUrl(params: URLSearchParams): string {
	const fallback = encodeURIComponent(PLAY_STORE_URL);
	return `intent://lesefluss.app/auth/app-callback?${params.toString()}#Intent;scheme=https;package=app.lesefluss;S.browser_fallback_url=${fallback};end`;
}

/**
 * Hands a pair link that opened in the browser (a camera app, an unverified App
 * Link) to the installed app. The code rides in the `code` extra, read back into
 * the fragment by the app's PairIntent; it never goes to a server.
 */
export function appPairIntentUrl(fragment: string): string | null {
	const code = parsePairFragment(fragment);
	if (!code) return null;
	const fallback = encodeURIComponent(PLAY_STORE_URL);
	return `intent://lesefluss.app/pair#Intent;scheme=https;package=app.lesefluss;S.code=${code.sid}.${code.secret};S.browser_fallback_url=${fallback};end`;
}
