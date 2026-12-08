// Must match apps/capacitor/src/services/app-variant.ts, the Android manifests and
// the desktop's scheme (apps/desktop/src/main/deep-link.ts).
const SCHEME_CALLBACK = "lesefluss://auth-callback";
const DEV_CALLBACK = "lesefluss-dev://auth-callback";
export const APP_CALLBACK_PATH = "/auth/app-callback";
// The host the release app's App Link intent filter claims.
const APP_LINK_ORIGIN = "https://lesefluss.app";

function siteOrigin(): string {
	try {
		const url = process.env.BETTER_AUTH_URL;
		return url ? new URL(url).origin : APP_LINK_ORIGIN;
	} catch {
		return APP_LINK_ORIGIN;
	}
}

/**
 * Where /auth/mobile-callback hands the sign-in over. The release app gets a
 * verified App Link when it sent a PKCE challenge (LESE-272): only the app
 * signed with a certificate in assetlinks.json opens it, unlike a custom
 * scheme any app can register. The released 2.2 app sends no challenge and
 * keeps `lesefluss://`. The desktop app (`app=desktop`, LESE-126.5) has no
 * App Link and gets `lesefluss://` too, but only with a challenge: an app that
 * catches the link holds a code it cannot redeem without the desktop's
 * verifier. The dev build (`app=dev`, LESE-134.9) keeps its own scheme, only
 * on a server that sets LESEFLUSS_ALLOW_DEV_APP=true. Null for anything else,
 * so nothing leaves for an app this server does not serve.
 */
export function mobileCallbackBase(
	app: string | undefined,
	{ hasChallenge }: { hasChallenge: boolean },
): string | null {
	if (app === undefined) {
		return hasChallenge ? `${siteOrigin()}${APP_CALLBACK_PATH}` : SCHEME_CALLBACK;
	}
	if (app === "desktop") return hasChallenge ? SCHEME_CALLBACK : null;
	if (app === "dev" && process.env.LESEFLUSS_ALLOW_DEV_APP === "true") return DEV_CALLBACK;
	return null;
}

/**
 * `code` for an app that sent a PKCE challenge; `token` only for the released 2.2 app,
 * which cannot exchange one.
 */
/** A hand-over code is base64url of 32 random bytes. */
export const HANDOFF_CODE_LENGTH = 43;

export type MobileHandoffCredential = { code: string } | { token: string };

/**
 * A web link carries the credential in the fragment: if the link ever opens
 * in the browser, it never reaches a server log or the analytics script.
 */
export function buildMobileDeepLink(
	base: string,
	credential: MobileHandoffCredential,
	state: string,
): string {
	const params = new URLSearchParams(credential);
	params.set("state", state);
	return `${base}${/^https?:\/\//.test(base) ? "#" : "?"}${params.toString()}`;
}

/**
 * What the hand-over page shows for an app the link did not reach (LESE-399): the
 * link's own single-use code, which only the verifier of the app that started this
 * sign-in redeems, and the state that app checks first. A legacy token is a session
 * on its own, so it is never shown.
 */
export function handoverCodeFor(
	credential: MobileHandoffCredential,
	state: string,
): string | undefined {
	return "code" in credential ? `${credential.code}.${state}` : undefined;
}

export function mobileCallbackPath(search: {
	state?: string;
	challenge?: string;
	app?: string;
}): string {
	const params = new URLSearchParams();
	if (search.state) params.set("state", search.state);
	if (search.challenge) params.set("challenge", search.challenge);
	if (search.app) params.set("app", search.app);
	const query = params.toString();
	return `/auth/mobile-callback${query ? `?${query}` : ""}`;
}
