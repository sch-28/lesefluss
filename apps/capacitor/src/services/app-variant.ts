import { App } from "@capacitor/app";

/**
 * The dev build (LESE-134.9) installs beside the release app as its own app;
 * `scripts/build-dev-app.mjs` sets the marker. Read per call, not at load, so
 * tests can stub it.
 */
export const isDevBuild = (): boolean => import.meta.env?.VITE_APP_VARIANT === "dev";

/**
 * The installed application id, not the bundle marker, picks the sign-in
 * scheme: a bundle packed by the other Gradle variant must still get its token
 * back, never hand it to the other app.
 */
export async function isDevAppInstall(): Promise<boolean> {
	try {
		return (await App.getInfo()).id.endsWith(".dev");
	} catch {
		return false;
	}
}

/**
 * Both schemes are accepted: Android only delivers the one this APK's manifest
 * registers, and the state nonce ties the callback to its own sign-in. Must
 * match build.gradle's manifestPlaceholders and apps/web/src/lib/mobile-callback.ts.
 */
const AUTH_CALLBACKS = ["lesefluss://auth-callback", "lesefluss-dev://auth-callback"];

export const isAuthCallbackUrl = (url: string): boolean =>
	AUTH_CALLBACKS.some((callback) => url.startsWith(callback));
