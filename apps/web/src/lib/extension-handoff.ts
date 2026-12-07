import { APIError } from "better-auth/api";
import { z } from "zod";
import { isAllowedExtensionRedirectUri } from "./allowed-origins";
import { auth } from "./auth";
import type { MobileHandoffCredential } from "./mobile-callback";
import { CHALLENGE_PATTERN } from "./mobile-handoff";

export const ExtensionSearchSchema = z.object({
	redirectUri: z.string().nullable(),
	state: z.string().optional(),
	challenge: z.string().optional(),
});
export type ExtensionSearch = z.infer<typeof ExtensionSearchSchema>;

export type ExtensionCallbackResult =
	| { kind: "ok"; callbackUrl: string }
	| { kind: "signed-out" }
	| { kind: "error" };

/** The credential rides in the fragment, which never reaches a server. */
export function buildExtensionCallbackUrl(
	redirectUri: string,
	credential: MobileHandoffCredential,
	state: string | undefined,
): string {
	const url = new URL(redirectUri);
	const params = new URLSearchParams(credential);
	if (state) params.set("state", state);
	url.hash = params.toString();
	return url.toString();
}

/**
 * What /auth/extension-callback hands the extension. With a PKCE challenge, a code
 * only the extension's verifier redeems (LESE-392). Without one (extension 1.0.1),
 * a session of its own, never the browser's: the redirect URI is an allowlisted
 * chromiumapp.org / allizom.org address that only the browser's identity API of
 * that extension intercepts, a normal tab cannot load it, and the extension checks
 * the state, so no page that sends a signed-in browser here can read the token.
 */
export async function extensionCallbackFor(
	search: ExtensionSearch,
	headers: Headers,
): Promise<ExtensionCallbackResult> {
	const { redirectUri, state, challenge } = search;
	if (!redirectUri || !isAllowedExtensionRedirectUri(redirectUri)) return { kind: "error" };
	if (challenge !== undefined && !CHALLENGE_PATTERN.test(challenge)) return { kind: "error" };
	const session = await auth.api.getSession({ headers });
	if (!session) return { kind: "signed-out" };
	try {
		const credential: MobileHandoffCredential = challenge
			? await auth.api.createMobileHandoffCode({ headers, body: { challenge } })
			: await auth.api.createLegacyMobileSession({ headers });
		return { kind: "ok", callbackUrl: buildExtensionCallbackUrl(redirectUri, credential, state) };
	} catch (err) {
		if (err instanceof APIError) return { kind: "error" };
		throw err;
	}
}
