import { Browser } from "@capacitor/browser";
import { isDevAppInstall } from "../app-variant";
import { SYNC_URL } from "./auth-client";
import { beginAuthLoginHandoff } from "./session";

/**
 * Native sign-in through the system browser: the website signs the user in
 * and bounces back through the auth-callback deep link, which sync-context
 * completes after checking the state nonce issued here. `app=dev` asks the
 * server for the dev app's own scheme.
 */
export async function openBrowserSignIn(): Promise<void> {
	const { state, challenge } = await beginAuthLoginHandoff();
	const params = new URLSearchParams({ state, challenge });
	if (await isDevAppInstall()) params.set("app", "dev");
	await Browser.open({ url: `${SYNC_URL}/auth/mobile-callback?${params.toString()}` });
}
