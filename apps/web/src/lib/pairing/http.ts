import { isPairSid, PAIR_MAX_BLOB_CHARS } from "@lesefluss/core/pairing";
import { z } from "zod";
import type { PairGate } from "./gate";
import type { PairAdmission, PairError, PairingStore } from "./store";

const sid = z.string().refine(isPairSid);
const token = z.string().min(20).max(64);
// A raw P-256 point and a SHA-256 commitment, base64url.
const publicKey = z.string().regex(/^[A-Za-z0-9_-]{87}$/);
const commitment = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const bodies = {
	create: z.object({ commitment, scope: z.enum(["self", "account"]).default("self") }),
	// A client that leaves out `accepts` predates account pairings and cannot join one.
	open: z.object({ sid, accepts: z.array(z.string().max(32)).max(8).optional() }),
	answer: z.object({ sid, key: publicKey }),
	decline: z.object({ sid }),
	send: z.object({ sid, token, blob: z.string().min(1).max(PAIR_MAX_BLOB_CHARS) }),
	receive: z.object({ sid, token, after: z.number().int().min(0).max(100) }),
	close: z.object({ sid, token, reason: z.enum(["done", "cancelled", "failed"]) }),
};

export type PairAction = keyof typeof bodies;
export const isPairAction = (action: string): action is PairAction => Object.hasOwn(bodies, action);

// A little over the largest blob with its JSON frame; anything bigger is refused unread.
const MAX_BODY_CHARS = PAIR_MAX_BLOB_CHARS + 1024;

const STATUS: Record<PairError, number> = {
	gone: 410,
	answered: 409,
	forbidden: 404,
	limit: 429,
	full: 429,
};

const UPDATE_REQUIRED = { error: "update_required" } as const;

const json = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * One pairing call; a session the caller may not join looks exactly like one
 * that does not exist.
 */
export async function handlePairRequest(
	store: PairingStore,
	gate: PairGate,
	userId: string,
	action: string,
	request: Request,
): Promise<Response> {
	if (!isPairAction(action)) return json({ error: "Not found" }, 404);
	const length = Number(request.headers.get("content-length") ?? 0);
	if (length > MAX_BODY_CHARS) return json({ error: "Too large" }, 413);
	const text = await request.text().catch(() => "");
	if (text.length > MAX_BODY_CHARS) return json({ error: "Too large" }, 413);
	let raw: unknown = null;
	try {
		raw = JSON.parse(text);
	} catch {}
	const result = await run(store, gate, userId, action, raw, request.signal);
	if (!result) return json({ error: "Invalid request" }, 400);
	if (result === UPDATE_REQUIRED) return json(result, 426);
	if ("error" in result && typeof result.error === "string") {
		const error = result.error as PairError;
		return json({ error }, error === "forbidden" ? STATUS.gone : STATUS[error]);
	}
	return json(result);
}

/**
 * Admits the caller to another account's pairing; the gate runs on every open
 * and answer, so a friendship ended or a block set in between refuses the
 * answer. Null when the sid is no account pairing of someone else, so the
 * caller takes the same-account path. The join budget must be charged before
 * this looks the sid up, or a spent budget would tell which sids exist.
 */
async function admitToAccount(
	store: PairingStore,
	gate: PairGate,
	userId: string,
	sid: string,
): Promise<{ error: PairError } | PairAdmission | null> {
	const target = store.peekAccountInitiator(sid);
	if (!target || target.initiatorUserId === userId) return null;
	return (await gate(target.initiatorUserId, userId)) ?? { error: "gone" };
}

async function run(
	store: PairingStore,
	gate: PairGate,
	userId: string,
	action: PairAction,
	raw: unknown,
	signal: AbortSignal,
): Promise<object | null> {
	switch (action) {
		case "create": {
			const body = bodies.create.safeParse(raw);
			return body.success ? store.create(userId, body.data.commitment, body.data.scope) : null;
		}
		case "open": {
			const body = bodies.open.safeParse(raw);
			if (!body.success) return null;
			// Opening one's own session stays free, as it was before account pairings.
			const own = store.isOwnSession(userId, body.data.sid);
			if (!own && !store.takeJoinBudget(userId)) return { error: "limit" };
			const admitted = await admitToAccount(store, gate, userId, body.data.sid);
			if (!admitted) return store.open(userId, body.data.sid);
			if ("error" in admitted) return admitted;
			if (!body.data.accepts?.includes("account")) return UPDATE_REQUIRED;
			const opened = store.open(userId, body.data.sid, true);
			return "error" in opened
				? opened
				: { ...opened, scope: "account", peer: admitted.initiator, you: admitted.joiner };
		}
		case "answer": {
			const body = bodies.answer.safeParse(raw);
			if (!body.success) return null;
			// A same-account answer is counted inside store.answer, before its own lookup.
			if (store.peekAccountInitiator(body.data.sid) && !store.takeJoinBudget(userId)) {
				return { error: "limit" };
			}
			const admitted = await admitToAccount(store, gate, userId, body.data.sid);
			if (!admitted) return store.answer(userId, body.data.sid, body.data.key);
			if ("error" in admitted) return admitted;
			return store.answer(userId, body.data.sid, body.data.key, admitted);
		}
		case "decline": {
			const body = bodies.decline.safeParse(raw);
			if (!body.success) return null;
			if (!store.takeJoinBudget(userId)) return { error: "limit" };
			const admitted = await admitToAccount(store, gate, userId, body.data.sid);
			if (!admitted) return { error: "gone" };
			if ("error" in admitted) return admitted;
			return store.decline(userId, body.data.sid);
		}
		case "send": {
			const body = bodies.send.safeParse(raw);
			return body.success
				? store.post(userId, body.data.sid, body.data.token, body.data.blob)
				: null;
		}
		case "receive": {
			const body = bodies.receive.safeParse(raw);
			return body.success
				? store.poll(userId, body.data.sid, body.data.token, body.data.after, signal)
				: null;
		}
		case "close": {
			const body = bodies.close.safeParse(raw);
			return body.success
				? store.close(userId, body.data.sid, body.data.token, body.data.reason)
				: null;
		}
	}
}
