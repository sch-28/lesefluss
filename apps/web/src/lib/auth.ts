import { DEVICE_LINK_CLIENT_ID } from "@lesefluss/core";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { admin, bearer, deviceAuthorization } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { db } from "~/db";
import * as authSchema from "~/db/auth-schema";
import { AUTH_BASE_PATH, getTrustedAuthOrigins, isDesktopPasswordSignIn } from "./allowed-origins";
import { DISABLED_AUTH_PATHS } from "./auth-disabled-paths";
import { authRateRules, SIGN_IN_PATH, unaddressedSignInRefusal } from "./auth-rate-rules";
import { CLIENT_ADDRESS_HEADER } from "./client-address";
import { generateDeviceLinkUserCode } from "./device-link-code";
import { passwordResetEmail, sendMail, verificationEmail } from "./mailer";
import { mobileHandoff } from "./mobile-handoff";

function requireEnv(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is required`);
	return value;
}

// The desktop's password sign-in trusts app://localhost, and better-auth matches an app://
// pattern by prefix, so any target it would check (body or query) is refused, not admitted.
const REDIRECT_TARGET_FIELDS = [
	"callbackURL",
	"redirectTo",
	"errorCallbackURL",
	"newUserCallbackURL",
] as const;

function carriesRedirectTarget(ctx: {
	body?: Record<string, unknown>;
	query?: Record<string, unknown>;
}): boolean {
	return REDIRECT_TARGET_FIELDS.some(
		(field) => ctx.body?.[field] !== undefined || ctx.query?.[field] !== undefined,
	);
}

// Server-only - never import this file in client components.
// Use ~/lib/auth-client for browser-side session access.
export const auth = betterAuth({
	database: drizzleAdapter(db, {
		provider: "pg",
		schema: authSchema,
	}),
	emailAndPassword: {
		enabled: true,
		requireEmailVerification: true,
		// A reset is what a user does after a suspected takeover; the attacker's sessions must end with it.
		revokeSessionsOnPasswordReset: true,
		sendResetPassword: async ({ user, url }) => {
			await sendMail({ to: user.email, ...passwordResetEmail(url) });
		},
	},
	emailVerification: {
		sendOnSignUp: true,
		sendOnSignIn: true,
		autoSignInAfterVerification: true,
		sendVerificationEmail: async ({ user, url }) => {
			await sendMail({ to: user.email, ...verificationEmail(url) });
		},
	},
	rateLimit: {
		enabled: true,
		window: 60,
		max: 10,
		storage: "memory",
		// Direct hits on the device endpoints. Approve and verify take a user code:
		// 32^8 codes, 10 minute lifetime, a handful of guesses per IP per minute
		// keeps brute force hopeless. The website's /link page calls auth.api
		// server-side and is limited separately in lib/device-link.ts.
		// The token poll runs every 3 s for up to 10 minutes; the limiter's count
		// only resets after a full idle window, so its window must be shorter
		// than the poll interval or the 11th poll gets a 429.
		customRules: authRateRules({
			"/device/code": { window: 60, max: 5 },
			"/device/token": { window: 2, max: 5 },
			"/device/approve": { window: 60, max: 10 },
			"/device/deny": { window: 60, max: 10 },
			"/device": { window: 60, max: 20 },
		}),
	},
	// The server entry sets this header from the trusted proxy hop and drops any
	// copy the client sent (lib/client-address.ts).
	advanced: {
		ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
		// better-auth turns the origin and redirect checks off under a test runner;
		// pinned on so the integration tests run the checks production runs.
		disableOriginCheck: false,
	},
	hooks: {
		before: createAuthMiddleware(async (ctx) => {
			if (ctx.path !== SIGN_IN_PATH) return;
			if (ctx.request && isDesktopPasswordSignIn(ctx.request) && carriesRedirectTarget(ctx)) {
				throw new APIError("FORBIDDEN", {
					message: "Invalid callbackURL",
					code: "INVALID_CALLBACK_URL",
				});
			}
			const retryAfter = unaddressedSignInRefusal(ctx.headers, ctx.body?.email);
			if (retryAfter !== null) {
				throw new APIError(
					"TOO_MANY_REQUESTS",
					{ message: "Too many requests. Please try again later." },
					{ "X-Retry-After": String(retryAfter) },
				);
			}
		}),
	},
	secret: requireEnv("BETTER_AUTH_SECRET"),
	baseURL: requireEnv("BETTER_AUTH_URL"),
	basePath: AUTH_BASE_PATH,
	trustedOrigins: getTrustedAuthOrigins,
	socialProviders: {
		google: {
			clientId: requireEnv("GOOGLE_CLIENT_ID"),
			clientSecret: requireEnv("GOOGLE_CLIENT_SECRET"),
			prompt: "select_account",
		},
		discord: {
			clientId: requireEnv("DISCORD_CLIENT_ID"),
			clientSecret: requireEnv("DISCORD_CLIENT_SECRET"),
		},
	},
	// Pinned rather than left to the default: a Google or Discord sign-in must
	// never attach itself to a password account whose owner never proved the email.
	account: { accountLinking: { requireLocalEmailVerified: true } },
	// tanstackStartCookies stays last: it forwards the cookies of every after-hook before it.
	plugins: [
		bearer(),
		admin(),
		deviceAuthorization({
			expiresIn: "10m",
			interval: "3s",
			generateUserCode: generateDeviceLinkUserCode,
			validateClient: (clientId) => clientId === DEVICE_LINK_CLIENT_ID,
			verificationUri: `${requireEnv("BETTER_AUTH_URL")}/link`,
		}),
		mobileHandoff(),
		tanstackStartCookies(),
	],
	disabledPaths: DISABLED_AUTH_PATHS,
});

export type Session = typeof auth.$Infer.Session;
export type AuthUser = typeof auth.$Infer.Session.user;
