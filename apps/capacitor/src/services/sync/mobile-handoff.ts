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

const handoffSignIns = new Map<string, Promise<void>>();

/**
 * One sign-in per hand-over code (LESE-405). The deep link and a pasted code carry the
 * same single-use code, so a second redeem could only be refused: a later caller joins
 * the running sign-in, and a finished one stays, so a late deep link is a no-op. A failed
 * one is dropped, so the user can try again.
 */
export function runHandoffSignIn(code: string, signIn: () => Promise<void>): Promise<void> {
	const running = handoffSignIns.get(code);
	if (running) return running;
	const attempt = signIn().catch((err: unknown) => {
		handoffSignIns.delete(code);
		throw err;
	});
	handoffSignIns.set(code, attempt);
	return attempt;
}
