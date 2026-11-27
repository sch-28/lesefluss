import { App } from "@capacitor/app";
import { APP_LINK_ORIGIN, claimedOrigin } from "./deep-links/parse";

/**
 * The dev build (LESE-134.9) installs beside the release app as its own app;
 * `scripts/build-dev-app.mjs` sets the marker. Read per call, not at load, so
 * tests can stub it.
 */
export const isDevBuild = (): boolean => import.meta.env?.VITE_APP_VARIANT === "dev";

/**
 * The installed application id, not the bundle marker, picks the sign-in
 * return: a bundle packed by the other Gradle variant must still get its code
 * back, never hand it to the other app.
 */
export async function isDevAppInstall(): Promise<boolean> {
	try {
		return (await App.getInfo()).id.endsWith(".dev");
	} catch {
		return false;
	}
}

/** Must match apps/web/src/lib/mobile-callback.ts and the App Link filter in AndroidManifest.xml. */
export const APP_CALLBACK_PATH = "/auth/app-callback";
/** Only the dev build's manifest registers it (src/dev/AndroidManifest.xml). */
const DEV_CALLBACK = "lesefluss-dev://auth-callback";

/**
 * The params of a sign-in callback, or null for any other URL. The release app
 * returns through the verified App Link (LESE-272), with the params in the
 * fragment, or in the query when the fallback page's intent carried them. The
 * custom scheme `lesefluss://` is refused: any app can register it.
 */
export function authCallbackParams(url: string): URLSearchParams | null {
	// Prefix match, not URL parsing: older Android WebViews (the Ayn Thor) leave
	// the host of a non-special scheme empty.
	if (url.startsWith(`${DEV_CALLBACK}?`)) {
		return new URLSearchParams(url.slice(DEV_CALLBACK.length + 1).split("#")[0]);
	}
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:" || parsed.pathname !== APP_CALLBACK_PATH) return null;
	if (parsed.origin !== APP_LINK_ORIGIN && parsed.origin !== claimedOrigin()) return null;
	return new URLSearchParams(parsed.hash ? parsed.hash.slice(1) : parsed.search);
}

export const isAuthCallbackUrl = (url: string): boolean => authCallbackParams(url) !== null;
