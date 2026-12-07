import { exchangeHandoffCode, HandoffCodeRefusedError } from "@lesefluss/core";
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

	try {
		return await exchangeHandoffCode(SYNC_URL, code, verifier);
	} catch (err) {
		throw new Error(
			err instanceof HandoffCodeRefusedError ? SIGN_IN_FAILED_MESSAGE : SIGN_IN_OFFLINE_MESSAGE,
		);
	}
}
