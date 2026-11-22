// Must match apps/capacitor/src/services/app-variant.ts and build.gradle's manifestPlaceholders.
const RELEASE_CALLBACK = "lesefluss://auth-callback";
const DEV_CALLBACK = "lesefluss-dev://auth-callback";

/**
 * Where /auth/mobile-callback hands the session token: the release app, or the
 * dev build (`app=dev`, LESE-134.9) only on a server that sets
 * LESEFLUSS_ALLOW_DEV_APP=true, such as staging. Null for anything else, so no
 * token leaves for an app this server does not serve.
 */
export function mobileCallbackBase(app: string | undefined): string | null {
	if (app === undefined) return RELEASE_CALLBACK;
	if (app === "dev" && process.env.LESEFLUSS_ALLOW_DEV_APP === "true") return DEV_CALLBACK;
	return null;
}

export function buildMobileDeepLink(
	base: string,
	token: string,
	state: string | undefined,
): string {
	const params = new URLSearchParams({ token });
	if (state) params.set("state", state);
	return `${base}?${params.toString()}`;
}

export function mobileCallbackPath(search: { state?: string; app?: string }): string {
	const params = new URLSearchParams();
	if (search.state) params.set("state", search.state);
	if (search.app) params.set("app", search.app);
	const query = params.toString();
	return `/auth/mobile-callback${query ? `?${query}` : ""}`;
}
