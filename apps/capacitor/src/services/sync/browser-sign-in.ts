import { Browser } from "@capacitor/browser";
import { log } from "../../utils/log";
import { APP_CALLBACK_PATH, isDevAppInstall } from "../app-variant";
import { claimedOrigin } from "../deep-links/parse";
import { getDesktopBridge } from "../desktop";
import { SYNC_URL } from "./auth-client";
import { AuthTab, type AuthTabResult } from "./auth-tab";
import { beginAuthLoginHandoff } from "./session";

// Set once the browser could not verify that this app owns the callback host
// (a build signed with a key assetlinks.json does not list): later sign-ins in
// this run go straight to the Custom Tab.
let isAuthTabUnverified = false;

/**
 * Native sign-in through the system browser: the website signs the user in
 * and hands a code back to the app, which sync-context redeems after checking
 * the state nonce issued here. The release app opens an Auth Tab that returns
 * through the https App Link (LESE-272); without one, a Custom Tab, where the
 * App Link or the page's "Open Lesefluss" tap returns. `app=dev` asks the
 * server for the dev app's own scheme. The desktop (LESE-126.5) opens the
 * system browser and asks with `app=desktop` for `lesefluss://`, which the
 * shell hands back to the app.
 */
export async function openBrowserSignIn(): Promise<void> {
	const { state, challenge } = await beginAuthLoginHandoff();
	const params = new URLSearchParams({ state, challenge });
	const desktop = getDesktopBridge();
	const isDev = !desktop && (await isDevAppInstall());
	if (desktop) params.set("app", "desktop");
	else if (isDev) params.set("app", "dev");
	const url = `${SYNC_URL}/auth/mobile-callback?${params.toString()}`;
	if (desktop) return desktop.openExternal(url);
	if (AuthTab && !isDev && !isAuthTabUnverified) {
		const opened = await AuthTab.open({
			url,
			redirectHost: new URL(claimedOrigin()).host,
			redirectPath: APP_CALLBACK_PATH,
		})
			.then((result) => result.opened)
			.catch((err) => {
				log.warn("auth", "auth tab failed:", err);
				return false;
			});
		if (opened) return;
	}
	await Browser.open({ url });
}

/** Hands a finished Auth Tab's callback on; restarts in a Custom Tab when the browser refused the App Link. */
export async function onAuthTabResult(
	result: AuthTabResult,
	handleCallback: (url: string) => void,
): Promise<void> {
	if (result.status === "ok" && result.url) {
		handleCallback(result.url);
		return;
	}
	if (result.status === "verification-failed") {
		log.warn("auth", "auth tab could not verify the callback host; using a custom tab");
		isAuthTabUnverified = true;
		await openBrowserSignIn();
	}
}
