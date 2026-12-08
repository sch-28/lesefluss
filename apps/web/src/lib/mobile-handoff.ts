import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { z } from "zod";
import { HANDOFF_CODE_LENGTH } from "./mobile-callback";
import { checkLimit } from "./rate-limit";

// The hand-over from /auth/mobile-callback carries a single-use code, not a session:
// whatever catches the link (the App Link, the dev scheme, the fallback page's intent)
// gets nothing without the PKCE verifier that only the app that started holds (LESE-249).

// RFC 7636: base64url of a SHA-256 digest, and a verifier of 43 to 128 unreserved characters.
export const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const CODE_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${HANDOFF_CODE_LENGTH}}$`);

const CODE_LIFETIME_MS = 5 * 60 * 1000;
const IDENTIFIER_PREFIX = "mobile-handoff:";

function sha256(value: string): Buffer {
	return createHash("sha256").update(value).digest();
}

// Only the code's hash is stored, so the table never holds a usable code.
function identifierFor(code: string): string {
	return `${IDENTIFIER_PREFIX}${sha256(code).toString("hex")}`;
}

export function challengeFor(verifier: string): string {
	return sha256(verifier).toString("base64url");
}

// Per user, shared by every way a sign-in leaves the browser for an app.
export const HANDOFF_MINT_LIMIT = { max: 20, windowMs: 10 * 60 * 1000 };

type MintingSession = {
	session: { id: string; impersonatedBy?: string | null };
	user: { id: string };
};

// An admin's impersonation session stays in the browser: handing it to an app would
// outlive the admin's "stop impersonating".
function assertMayHandOver(session: MintingSession): void {
	if (session.session.impersonatedBy) throw new APIError("FORBIDDEN");
	if (!checkLimit(`mobile-handoff:${session.user.id}`, HANDOFF_MINT_LIMIT).ok) {
		throw new APIError("TOO_MANY_REQUESTS", { message: "Too many sign-in hand-overs" });
	}
}

// sessionId: the browser session that minted the code; the code dies with it (sign-out, revoke).
const StoredHandoff = z.object({
	userId: z.string().min(1),
	sessionId: z.string().min(1),
	challenge: z.string(),
});

function parseStoredHandoff(value: string): z.infer<typeof StoredHandoff> | null {
	try {
		const parsed = StoredHandoff.safeParse(JSON.parse(value));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

function invalidCode(): APIError {
	return new APIError("BAD_REQUEST", { message: "Invalid or expired sign-in code" });
}

export const mobileHandoff = () =>
	({
		id: "mobile-handoff",
		endpoints: {
			createMobileHandoffCode: createAuthEndpoint(
				"/mobile-handoff/code",
				{
					method: "POST",
					body: z.object({ challenge: z.string().regex(CHALLENGE_PATTERN) }),
					use: [sessionMiddleware],
					metadata: { SERVER_ONLY: true },
				},
				async (ctx) => {
					assertMayHandOver(ctx.context.session);
					const code = randomBytes(32).toString("base64url");
					await ctx.context.internalAdapter.createVerificationValue({
						identifier: identifierFor(code),
						value: JSON.stringify({
							userId: ctx.context.session.user.id,
							sessionId: ctx.context.session.session.id,
							challenge: ctx.body.challenge,
						}),
						expiresAt: new Date(Date.now() + CODE_LIFETIME_MS),
					});
					return ctx.json({ code });
				},
			),
			// The released 2.2 app can only take a session token; it gets its own
			// session, so the browser's stays in the browser and either can be revoked.
			createLegacyMobileSession: createAuthEndpoint(
				"/mobile-handoff/legacy-session",
				{ method: "POST", use: [sessionMiddleware], metadata: { SERVER_ONLY: true } },
				async (ctx) => {
					assertMayHandOver(ctx.context.session);
					const session = await ctx.context.internalAdapter.createSession(
						ctx.context.session.user.id,
					);
					if (!session) throw new APIError("INTERNAL_SERVER_ERROR");
					return ctx.json({ token: session.token });
				},
			),
			exchangeMobileHandoffCode: createAuthEndpoint(
				"/mobile-handoff/exchange",
				{
					method: "POST",
					body: z.object({
						code: z.string().regex(CODE_PATTERN),
						verifier: z.string().regex(VERIFIER_PATTERN),
					}),
				},
				async (ctx) => {
					// Consumed before the verifier is checked: a wrong guess burns the code.
					const row = await ctx.context.internalAdapter.consumeVerificationValue(
						identifierFor(ctx.body.code),
					);
					if (!row) throw invalidCode();
					const stored = parseStoredHandoff(row.value);
					if (!stored) throw invalidCode();
					const expected = Buffer.from(stored.challenge);
					const actual = Buffer.from(challengeFor(ctx.body.verifier));
					if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
						throw invalidCode();
					}
					const live = await ctx.context.internalAdapter.listSessions(stored.userId);
					const now = Date.now();
					const isMinterLive = live.some(
						(s) => s.id === stored.sessionId && new Date(s.expiresAt).getTime() > now,
					);
					if (!isMinterLive) {
						throw invalidCode();
					}
					const session = await ctx.context.internalAdapter.createSession(stored.userId);
					if (!session) throw new APIError("INTERNAL_SERVER_ERROR");
					return ctx.json({ token: session.token });
				},
			),
		},
	}) satisfies BetterAuthPlugin;
