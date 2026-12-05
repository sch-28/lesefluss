import { AuthedFetchError, authedFetch } from "../authed-fetch";

export type PairServerItem = { kind: "answer"; key: string } | { kind: "message"; blob: string };

export type PairServerPoll =
	| { state: "open"; items: PairServerItem[] }
	| { state: "closed"; reason: "done" | "cancelled" | "failed" | "expired"; byPeer: boolean };

/** `gone`: expired, closed or never there; `answered`: another device took the code first. */
export type PairServerProblem = "gone" | "answered" | "limit" | "network";

export class PairServerError extends Error {
	constructor(readonly problem: PairServerProblem) {
		super(problem);
		this.name = "PairServerError";
	}
}

/** The relay: it only ever sees a commitment, public keys, proofs and sealed blobs. */
export type PairTransport = {
	create(commitment: string): Promise<{ sid: string; token: string; expiresAt: number }>;
	open(sid: string): Promise<{ commitment: string; expiresAt: number }>;
	answer(sid: string, key: string): Promise<{ token: string; expiresAt: number }>;
	send(sid: string, token: string, blob: string): Promise<void>;
	receive(sid: string, token: string, after: number, signal: AbortSignal): Promise<PairServerPoll>;
	close(sid: string, token: string, reason: "done" | "cancelled" | "failed"): Promise<void>;
};

function problemOf(err: unknown): PairServerProblem {
	if (!(err instanceof AuthedFetchError)) return "network";
	if (err.status === 409) return "answered";
	if (err.status === 429) return "limit";
	if (err.status === 410) return "gone";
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
	create: (commitment) => call("create", { commitment }),
	open: (sid) => call("open", { sid }),
	answer: (sid, key) => call("answer", { sid, key }),
	send: async (sid, token, blob) => {
		await call("send", { sid, token, blob });
	},
	receive: (sid, token, after, signal) => call("receive", { sid, token, after }, signal),
	close: async (sid, token, reason) => {
		await call("close", { sid, token, reason });
	},
};
