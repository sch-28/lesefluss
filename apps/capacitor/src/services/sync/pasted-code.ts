import { exchangeHandoffCode, HandoffCodeRefusedError } from "@lesefluss/core";
import { SecretStorageUnavailableError } from "../secure-store";
import { SYNC_URL } from "./auth-client";
import { runHandoffSignIn } from "./mobile-handoff";
import {
	consumeAuthLoginHandoffState,
	consumeAuthLoginVerifier,
	peekAuthLoginHandoff,
} from "./session";
import { SIGN_IN_OFFLINE_MESSAGE } from "./sign-in-copy";

/**
 * The hand-over page shows `<code>.<state>` for an app the deep link did not reach
 * (LESE-399): the same single-use code the link carries, redeemed with this app's own
 * PKCE verifier, so a code copied off someone else's screen is worth nothing here.
 */
const PASTED_CODE = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9-]{1,128})$/;

export const PASTED_CODE_MESSAGES = {
	"not-a-code": "That doesn't look like a sign-in code. Copy the whole code from the browser page.",
	"no-pending":
		"Start with Continue in your browser first. The code only works in the app that started the sign-in.",
	"other-sign-in": "This code is from another sign-in. Start again with Continue in your browser.",
	refused: "This code has expired or was already used. Start the sign-in again.",
	unconfirmed:
		"The code was used, but the app couldn't confirm the sign-in. Check your connection and press Sign in again.",
	offline: SIGN_IN_OFFLINE_MESSAGE,
	server: "The server couldn't take the code right now. Try again in a moment.",
} as const;

export type PastedCodeProblem = keyof typeof PASTED_CODE_MESSAGES;

export class PastedCodeError extends Error {
	constructor(readonly problem: PastedCodeProblem) {
		super(PASTED_CODE_MESSAGES[problem]);
	}
}

/** Whitespace a copy or a line wrap adds is dropped; anything else must match exactly. */
export function parsePastedCode(raw: string): { code: string; state: string } | null {
	const match = PASTED_CODE.exec(raw.replace(/\s+/g, ""));
	return match ? { code: match[1], state: match[2] } : null;
}

const unconfirmedTokens = new Map<string, string>();

/**
 * Exchanges a pasted code for a session token and signs in with it. The pending sign-in
 * is spent only on success, so a typo or a code from another sign-in leaves the user free
 * to paste the right one. A code already being redeemed, by this field or by the deep
 * link, is joined: the server burns a code on its first use.
 */
export function redeemPastedCode(
	raw: string,
	completeLogin: (token: string) => Promise<void>,
): Promise<void> {
	const parsed = parsePastedCode(raw);
	if (!parsed) return Promise.reject(new PastedCodeError("not-a-code"));
	return runHandoffSignIn(parsed.code, () => redeem(parsed, completeLogin));
}

async function redeem(
	parsed: { code: string; state: string },
	completeLogin: (token: string) => Promise<void>,
): Promise<void> {
	const token = unconfirmedTokens.get(parsed.code) ?? (await exchange(parsed));
	try {
		await completeLogin(token);
	} catch (err) {
		// That device lost the session already (endUnstoredSession); a retry cannot keep it.
		if (err instanceof SecretStorageUnavailableError) throw err;
		// The code is spent on the server; the session it bought may still be good.
		unconfirmedTokens.set(parsed.code, token);
		throw new PastedCodeError("unconfirmed");
	}
	unconfirmedTokens.delete(parsed.code);
}

async function exchange({ code, state }: { code: string; state: string }): Promise<string> {
	const pending = await peekAuthLoginHandoff();
	if (!pending.state || !pending.verifier) throw new PastedCodeError("no-pending");
	if (pending.state !== state) throw new PastedCodeError("other-sign-in");

	let token: string;
	try {
		token = await exchangeHandoffCode(SYNC_URL, code, pending.verifier);
	} catch (err) {
		if (!(err instanceof HandoffCodeRefusedError)) throw new PastedCodeError("offline");
		throw new PastedCodeError(err.isServerFault ? "server" : "refused");
	}
	await consumeAuthLoginHandoffState();
	await consumeAuthLoginVerifier();
	return token;
}
