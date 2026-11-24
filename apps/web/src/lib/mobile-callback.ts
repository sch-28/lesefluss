// Must match apps/capacitor/src/services/app-variant.ts and build.gradle's manifestPlaceholders.
const RELEASE_CALLBACK = "lesefluss://auth-callback";
const DEV_CALLBACK = "lesefluss-dev://auth-callback";

/**
 * Where /auth/mobile-callback hands the sign-in over: the release app, or the
 * dev build (`app=dev`, LESE-134.9) only on a server that sets
 * LESEFLUSS_ALLOW_DEV_APP=true, such as staging. Null for anything else, so
 * nothing leaves for an app this server does not serve.
 */
export function mobileCallbackBase(app: string | undefined): string | null {
	if (app === undefined) return RELEASE_CALLBACK;
	if (app === "dev" && process.env.LESEFLUSS_ALLOW_DEV_APP === "true") return DEV_CALLBACK;
	return null;
}

/**
 * `code` for an app that sent a PKCE challenge; `token` only for the released 2.2 app,
 * which cannot exchange one.
 */
export type MobileHandoffCredential = { code: string } | { token: string };

export function buildMobileDeepLink(
	base: string,
	credential: MobileHandoffCredential,
	state: string,
): string {
	const params = new URLSearchParams(credential);
	params.set("state", state);
	return `${base}?${params.toString()}`;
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
