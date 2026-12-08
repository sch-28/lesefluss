import { exchangeHandoffCode, HandoffCodeRefusedError } from "@lesefluss/core";
import { SYNC_URL } from "./auth-client";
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
	offline: SIGN_IN_OFFLINE_MESSAGE,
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

let inFlight: Promise<string> | null = null;

/**
 * Exchanges a pasted code for a session token. The pending sign-in is spent only on
 * success, so a typo or a code from another sign-in leaves the user free to paste the
 * right one. A second submit while one is in flight joins it: the server burns a code
 * on its first use, so a parallel exchange could only fail.
 */
export function redeemPastedCode(raw: string): Promise<string> {
	if (!inFlight) {
		inFlight = redeem(raw).finally(() => {
			inFlight = null;
		});
	}
	return inFlight;
}

async function redeem(raw: string): Promise<string> {
	const parsed = parsePastedCode(raw);
	if (!parsed) throw new PastedCodeError("not-a-code");

	const pending = await peekAuthLoginHandoff();
	if (!pending.state || !pending.verifier) throw new PastedCodeError("no-pending");
	if (pending.state !== parsed.state) throw new PastedCodeError("other-sign-in");

	let token: string;
	try {
		token = await exchangeHandoffCode(SYNC_URL, parsed.code, pending.verifier);
	} catch (err) {
		throw new PastedCodeError(err instanceof HandoffCodeRefusedError ? "refused" : "offline");
	}
	await consumeAuthLoginHandoffState();
	await consumeAuthLoginVerifier();
	return token;
}
