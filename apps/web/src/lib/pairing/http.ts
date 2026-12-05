import { isPairSid, PAIR_MAX_BLOB_CHARS } from "@lesefluss/core/pairing";
import { z } from "zod";
import type { PairError, PairingStore } from "./store";

const sid = z.string().refine(isPairSid);
const token = z.string().min(20).max(64);
// A raw P-256 point and a SHA-256 commitment, base64url.
const publicKey = z.string().regex(/^[A-Za-z0-9_-]{87}$/);
const commitment = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const bodies = {
	create: z.object({ commitment }),
	open: z.object({ sid }),
	answer: z.object({ sid, key: publicKey }),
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

const json = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** One pairing call; another user's session looks exactly like one that does not exist. */
export async function handlePairRequest(
	store: PairingStore,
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
	const result = await run(store, userId, action, raw, request.signal);
	if (!result) return json({ error: "Invalid request" }, 400);
	if ("error" in result && typeof result.error === "string") {
		const error = result.error as PairError;
		return json({ error }, error === "forbidden" ? STATUS.gone : STATUS[error]);
	}
	return json(result);
}

async function run(
	store: PairingStore,
	userId: string,
	action: PairAction,
	raw: unknown,
	signal: AbortSignal,
): Promise<object | null> {
	switch (action) {
		case "create": {
			const body = bodies.create.safeParse(raw);
			return body.success ? store.create(userId, body.data.commitment) : null;
		}
		case "open": {
			const body = bodies.open.safeParse(raw);
			return body.success ? store.open(userId, body.data.sid) : null;
		}
		case "answer": {
			const body = bodies.answer.safeParse(raw);
			return body.success ? store.answer(userId, body.data.sid, body.data.key) : null;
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
