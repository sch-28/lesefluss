import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { z } from "zod";

// The hand-over from /auth/mobile-callback carries a single-use code, not a session:
// whatever catches the link (the App Link, the dev scheme, the fallback page's intent)
// gets nothing without the PKCE verifier that only the app that started holds (LESE-249).

// RFC 7636: base64url of a SHA-256 digest, and a verifier of 43 to 128 unreserved characters.
export const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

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

const StoredHandoff = z.object({ userId: z.string().min(1), challenge: z.string() });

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
					const code = randomBytes(32).toString("base64url");
					await ctx.context.internalAdapter.createVerificationValue({
						identifier: identifierFor(code),
						value: JSON.stringify({
							userId: ctx.context.session.user.id,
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
					const session = await ctx.context.internalAdapter.createSession(stored.userId);
					if (!session) throw new APIError("INTERNAL_SERVER_ERROR");
					return ctx.json({ token: session.token });
				},
			),
		},
	}) satisfies BetterAuthPlugin;
