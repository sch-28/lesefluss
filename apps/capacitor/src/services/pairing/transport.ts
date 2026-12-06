import type { SocialIdentity } from "@lesefluss/core";
import type { PairScope } from "@lesefluss/core/pairing";
import { AuthedFetchError, authedFetch } from "../authed-fetch";

/** An account code's answer names who joined (`peer`) and the account that showed it (`you`). */
export type PairServerItem =
	| { kind: "answer"; key: string; peer?: SocialIdentity; you?: SocialIdentity }
	| { kind: "message"; blob: string };

/** `peer`: the account that shows the code; `you`: the one opening it. Only on an account code. */
export type PairServerOpened = {
	commitment: string;
	expiresAt: number;
	scope?: PairScope;
	peer?: SocialIdentity;
	you?: SocialIdentity;
};

export type PairServerPoll =
	| { state: "open"; items: PairServerItem[] }
	| { state: "closed"; reason: "done" | "cancelled" | "failed" | "expired"; byPeer: boolean };

/**
 * `gone`: expired, closed or never there; `answered`: another device took the
 * code first; `update`: the server wants a newer client for this code.
 */
export type PairServerProblem = "gone" | "answered" | "limit" | "update" | "network";

export class PairServerError extends Error {
	constructor(readonly problem: PairServerProblem) {
		super(problem);
		this.name = "PairServerError";
	}
}

/** The relay: it only ever sees a commitment, public keys, proofs and sealed blobs. */
export type PairTransport = {
	create(
		commitment: string,
		scope?: PairScope,
	): Promise<{ sid: string; token: string; expiresAt: number }>;
	open(sid: string): Promise<PairServerOpened>;
	answer(sid: string, key: string): Promise<{ token: string; expiresAt: number }>;
	/** Turns an opened account code down before answering, so its sharer sees it end at once. */
	decline(sid: string): Promise<void>;
	send(sid: string, token: string, blob: string): Promise<void>;
	receive(sid: string, token: string, after: number, signal: AbortSignal): Promise<PairServerPoll>;
	close(sid: string, token: string, reason: "done" | "cancelled" | "failed"): Promise<void>;
};

function problemOf(err: unknown): PairServerProblem {
	if (!(err instanceof AuthedFetchError)) return "network";
	if (err.status === 409) return "answered";
	if (err.status === 429) return "limit";
	if (err.status === 410) return "gone";
	if (err.status === 426) return "update";
	return "network";
}

async function call<T>(action: string, body: object, signal?: AbortSignal): Promise<T> {
	try {
		const res = await authedFetch(`/api/pair/${action}`, {
			method: "POST",
			body: JSON.stringify(body),
			signal,
		});
		return (await res.json()) as T;
	} catch (err) {
		if (signal?.aborted) throw err;
		throw new PairServerError(problemOf(err));
	}
}

export const serverPairTransport: PairTransport = {
	create: (commitment, scope = "self") => call("create", { commitment, scope }),
	open: (sid) => call("open", { sid, accepts: ["account"] }),
	answer: (sid, key) => call("answer", { sid, key }),
	decline: async (sid) => {
		await call("decline", { sid });
	},
	send: async (sid, token, blob) => {
		await call("send", { sid, token, blob });
	},
	receive: (sid, token, after, signal) => call("receive", { sid, token, after }, signal),
	close: async (sid, token, reason) => {
		await call("close", { sid, token, reason });
	},
};
