import { createHash } from "node:crypto";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { auth } from "./auth";
import {
	buildMobileDeepLink,
	handoverCodeFor,
	type MobileHandoffCredential,
	mobileCallbackBase,
} from "./mobile-callback";
import { CHALLENGE_PATTERN } from "./mobile-handoff";

export const MobileSearchSchema = z.object({
	state: z.string().optional(),
	challenge: z.string().optional(),
	app: z.string().optional(),
});
export type MobileSearch = z.infer<typeof MobileSearchSchema>;

export type MobileDeepLinkResult =
	| { kind: "ok"; deepLink: string; handoverCode?: string }
	| { kind: "signed-out" }
	| { kind: "confirm"; email: string }
	| { kind: "refused"; reason: "app" | "request" };

// Set to "off" once the 2.2 app is gone: from then on a hand-over needs a challenge.
function legacyTokenAllowed(): boolean {
	return process.env.LESEFLUSS_LEGACY_MOBILE_TOKEN !== "off";
}

// __Host-: neither a sibling subdomain nor a plain-http response can set it.
export const MOBILE_FLOW_COOKIE = "__Host-lesefluss_mobile_flow";

/** Marks the flow the app's Custom Tab opened, so it survives the login (and OAuth) detour. */
export function mobileFlowMark({ state, challenge }: MobileSearch): string {
	return createHash("sha256")
		.update(`${state ?? ""}\n${challenge ?? ""}`)
		.digest("base64url");
}

function cookieValue(headers: Headers, name: string): string | undefined {
	for (const part of (headers.get("cookie") ?? "").split(";")) {
		const [key, ...value] = part.trim().split("=");
		if (key === name) return value.join("=");
	}
	return undefined;
}

// The app's Custom Tab arrives with "none". Any page can send a signed-in browser
// here, directly or through /login?redirect=, with a state and challenge of its own,
// so other arrivals hand over only for the flow the Custom Tab marked, or on a tap.
// No App Link pins the desktop's return: any local program that registers lesefluss://
// can open this page ("none", and then marked) with a verifier of its own, so it always asks.
function startedByTheApp(search: MobileSearch, headers: Headers): boolean {
	if (search.app === "desktop") return false;
	return (
		headers.get("sec-fetch-site") === "none" ||
		cookieValue(headers, MOBILE_FLOW_COOKIE) === mobileFlowMark(search)
	);
}

/** What /auth/mobile-callback hands the app for this browser's session. */
export async function mobileDeepLinkFor(
	search: MobileSearch,
	headers: Headers,
	{ confirmed = false }: { confirmed?: boolean } = {},
): Promise<MobileDeepLinkResult> {
	const { state, challenge } = search;
	const base = mobileCallbackBase(search.app, { hasChallenge: challenge !== undefined });
	if (!base) return { kind: "refused", reason: "app" };
	// Every app build sends a state; without one no app is waiting for this hand-over.
	if (!state || (challenge !== undefined && !CHALLENGE_PATTERN.test(challenge))) {
		return { kind: "refused", reason: "request" };
	}
	if (!challenge && !legacyTokenAllowed()) return { kind: "refused", reason: "app" };
	const session = await auth.api.getSession({ headers });
	if (!session) return { kind: "signed-out" };
	if (!confirmed && !startedByTheApp(search, headers))
		return { kind: "confirm", email: session.user.email };
	const credential = await credentialFor(challenge, headers).catch((err: unknown) => {
		if (err instanceof APIError) return null;
		throw err;
	});
	if (!credential) return { kind: "refused", reason: "request" };
	return {
		kind: "ok",
		deepLink: buildMobileDeepLink(base, credential, state),
		handoverCode: handoverCodeFor(credential, state),
	};
}

async function credentialFor(
	challenge: string | undefined,
	headers: Headers,
): Promise<MobileHandoffCredential> {
	if (challenge) return auth.api.createMobileHandoffCode({ headers, body: { challenge } });
	// The released 2.2 app sends no challenge and only understands a session token
	// (LESE-249): it cannot be told apart from anyone else who omits one.
	console.info("mobile-callback: legacy token hand-over");
	return auth.api.createLegacyMobileSession({ headers });
}
