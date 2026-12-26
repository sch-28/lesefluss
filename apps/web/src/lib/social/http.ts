import {
	BOOK_REVISIONS_CAPABILITY,
	FIRST_CONTENT_REV,
	MAX_CONTENT_REV,
	parseSyncCapabilities,
	SYNC_CAPABILITIES_HEADER,
} from "@lesefluss/core";
import type { z } from "zod";
import { checkLimit, type RateLimitOptions } from "~/lib/rate-limit";
import { isUuid } from "~/lib/uuid";
import { SocialError } from "./errors";

export function rateLimited(key: string, options: RateLimitOptions): Response | null {
	const { ok, retryAfter } = checkLimit(key, options);
	if (ok) return null;
	return Response.json(
		{ error: "Too many requests", reason: "rate_limited" },
		{ status: 429, headers: retryAfter ? { "Retry-After": String(retryAfter) } : undefined },
	);
}

export function socialErrorResponse(err: unknown): Response {
	if (err instanceof SocialError) {
		return Response.json(
			{ error: err.code, reason: err.code, retryAfterDays: err.retryAfterDays },
			{ status: err.status },
		);
	}
	throw err;
}

export async function parseJsonBody(request: Request): Promise<unknown> {
	try {
		return await request.json();
	} catch {
		return null;
	}
}

export function invalidPayloadResponse(): Response {
	return Response.json({ error: "Invalid payload", reason: "invalid" }, { status: 400 });
}

/** One bucket for every way of sending a friend request. */
export const FRIEND_REQUEST_LIMIT: RouteLimit = {
	key: "social-friend-request",
	max: 30,
	windowMs: 60 * 60_000,
};

export const AVATAR_RATE_LIMIT: RateLimitOptions = { max: 10, windowMs: 10 * 60_000 };

/** A client-supplied IANA zone, or undefined when it is missing or unknown to this runtime. */
export function validTimeZone(raw: string | null): string | undefined {
	if (!raw || raw.length > 64) return undefined;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: raw });
		return raw;
	} catch {
		return undefined;
	}
}

/** Counted per user: the bucket is `${key}:${userId}`. */
export type RouteLimit = { key: string } & RateLimitOptions;

type HandlerContext = {
	request: Request;
	context: { user: { id: string }; session: { id: string } };
};

type RunResult = Promise<unknown>;

async function respond(run: () => RunResult): Promise<Response> {
	try {
		const result = await run();
		if (result instanceof Response) return result;
		return Response.json(result === undefined ? { ok: true } : result);
	} catch (err) {
		return socialErrorResponse(err);
	}
}

/**
 * A route handler with the per-user limit and error mapping. `run` may return a
 * `Response` (sent as is), `undefined` (sent as `{ ok: true }`) or any other
 * value (sent as JSON); a thrown `SocialError` becomes its error response.
 */
export function socialAction(options: {
	limit: RouteLimit;
	run: (userId: string, request: Request, sessionId: string) => RunResult;
}) {
	return async ({ request, context }: HandlerContext): Promise<Response> => {
		const userId = context.user.id;
		const limited = rateLimited(`${options.limit.key}:${userId}`, options.limit);
		if (limited) return limited;
		return respond(() => options.run(userId, request, context.session.id));
	};
}

/** A POST handler whose JSON body must match `schema`, or the request is answered 400. */
export function socialPost<S extends z.ZodType>(options: {
	limit: RouteLimit;
	schema: S;
	run: (userId: string, body: z.output<S>, sessionId: string, request: Request) => RunResult;
}) {
	return socialAction({
		limit: options.limit,
		run: async (userId, request, sessionId) => {
			const parsed = options.schema.safeParse(await parseJsonBody(request));
			if (!parsed.success) return invalidPayloadResponse();
			return options.run(userId, parsed.data, sessionId, request);
		},
	});
}

/** A GET handler for `?id=<uuid>`; anything else is answered 400. */
export function socialGetById(options: {
	limit: RouteLimit;
	run: (userId: string, id: string, request: Request) => RunResult;
}) {
	return socialAction({
		limit: options.limit,
		run: async (userId, request) => {
			const id = new URL(request.url).searchParams.get("id") ?? "";
			if (!isUuid(id)) return invalidPayloadResponse();
			return options.run(userId, id, request);
		},
	});
}

/** What a social request's client reads; none for one that sends no header (every release up to 2.2). */
export function requestCapabilities(request: Request): ReadonlySet<string> {
	return parseSyncCapabilities(request.headers.get(SYNC_CAPABILITIES_HEADER));
}

/**
 * The revision of the book a social request's client holds: the first for a
 * client that does not declare `book-revisions` (every released one), else
 * the one it states. Undefined when a capable client states none or a bad one:
 * its row's revision then stands in.
 */
export function requestClientRev(request: Request, stated: unknown): number | undefined {
	if (!requestCapabilities(request).has(BOOK_REVISIONS_CAPABILITY)) return FIRST_CONTENT_REV;
	const rev = typeof stated === "string" && /^\d{1,5}$/.test(stated) ? Number(stated) : stated;
	if (typeof rev !== "number" || !Number.isInteger(rev)) return undefined;
	return rev >= FIRST_CONTENT_REV && rev <= MAX_CONTENT_REV ? rev : undefined;
}
