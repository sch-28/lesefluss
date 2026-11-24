import { SYNC_URL } from "./auth-client";
import { SIGN_IN_FAILED_MESSAGE, SIGN_IN_OFFLINE_MESSAGE } from "./sign-in-copy";

/**
 * Redeems the single-use `code` of a state-checked auth-callback deep link with
 * this app's PKCE verifier (LESE-249). A bare `token` is refused: this app always
 * sends a challenge, so a token in its callback means the hand-over was downgraded.
 */
export async function sessionTokenFromCallback(
	params: URLSearchParams,
	verifier: string | null,
): Promise<string> {
	const code = params.get("code");
	if (!code || !verifier) throw new Error(SIGN_IN_FAILED_MESSAGE);

	let res: Response;
	try {
		res = await fetch(`${SYNC_URL}/api/auth/mobile-handoff/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code, verifier }),
		});
	} catch {
		throw new Error(SIGN_IN_OFFLINE_MESSAGE);
	}
	const body: unknown = await res.json().catch(() => null);
	const token =
		typeof body === "object" && body !== null ? (body as { token?: unknown }).token : undefined;
	if (!res.ok || typeof token !== "string" || token === "") {
		throw new Error(SIGN_IN_FAILED_MESSAGE);
	}
	return token;
}
