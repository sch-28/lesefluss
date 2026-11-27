// @vitest-environment node
//
// Redirect and app hand-over checks through better-auth's own handler against
// a real Postgres database (LESE-249). Skipped when DATABASE_URL is unset.
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { withClientAddress } from "./client-address";
import { challengeFor } from "./mobile-handoff";

const hasDb = Boolean(process.env.DATABASE_URL);

process.env.BETTER_AUTH_SECRET ??= "test-secret";
process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
process.env.GOOGLE_CLIENT_ID ??= "test";
process.env.GOOGLE_CLIENT_SECRET ??= "test";
process.env.DISCORD_CLIENT_ID ??= "test";
process.env.DISCORD_CLIENT_SECRET ??= "test";
process.env.RESEND_API_KEY ??= "test";

const sentLinks = vi.hoisted(() => [] as string[]);
vi.mock("~/lib/mailer", () => ({
	sendMail: vi.fn(async ({ html }: { html: string }) => {
		sentLinks.push(html);
	}),
	verificationEmail: (url: string) => ({ subject: "verify", html: url }),
	passwordResetEmail: (url: string) => ({ subject: "reset", html: url }),
}));

const APP_ORIGIN = "https://localhost";

function pkcePair() {
	const verifier = randomBytes(32).toString("base64url");
	return { verifier, challenge: challengeFor(verifier) };
}

describe.skipIf(!hasDb)("mobile sign-in (LESE-249)", async () => {
	const { auth } = await import("./auth");
	const { db } = await import("~/db");
	const { session, user, verification } = await import("~/db/auth-schema");
	const { MOBILE_FLOW_COOKIE, mobileDeepLinkFor, mobileFlowMark } = await import(
		"./mobile-deep-link"
	);

	const base = process.env.BETTER_AUTH_URL as string;
	const email = `test-mobile-${randomUUID().slice(0, 8)}@example.com`;
	const password = "a-long-enough-password";
	// A fresh address per request keeps better-auth's per-IP limits out of the way.
	const anyAddress = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
	let browserCookie = "";
	let browserToken = "";

	const send = (path: string, init: { body?: unknown; origin?: string; headers?: HeadersInit }) =>
		auth.handler(
			withClientAddress(
				new Request(`${base}/api/auth${path}`, {
					method: init.body === undefined ? "GET" : "POST",
					headers: {
						...(init.body === undefined ? {} : { "content-type": "application/json" }),
						...(init.origin ? { origin: init.origin } : {}),
						"x-forwarded-for": anyAddress(),
						...init.headers,
					},
					...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
				}),
			),
		);
	const browserHeaders = (fetchSite = "none") =>
		new Headers({ cookie: browserCookie, "sec-fetch-site": fetchSite });
	const deepLinkParams = (deepLink: string) => {
		const url = new URL(deepLink.replace(/^lesefluss:/, "https:"));
		return url.hash ? new URLSearchParams(url.hash.slice(1)) : url.searchParams;
	};
	const exchange = (code: string | null, verifier: string) =>
		send("/mobile-handoff/exchange", { origin: APP_ORIGIN, body: { code, verifier } });
	const sessionEmail = async (token: string) => {
		const res = await send("/get-session", { headers: { authorization: `Bearer ${token}` } });
		return ((await res.json()) as { user?: { email?: string } } | null)?.user?.email;
	};

	beforeAll(async () => {
		expect(
			(await send("/sign-up/email", { origin: base, body: { email, password, name: "Mobile" } }))
				.status,
		).toBe(200);
		await db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
		const signIn = await send("/sign-in/email", { origin: APP_ORIGIN, body: { email, password } });
		expect(signIn.status).toBe(200);
		browserCookie = signIn.headers
			.getSetCookie()
			.map((cookie) => cookie.split(";")[0])
			.join("; ");
		browserToken = ((await signIn.json()) as { token: string }).token;
	});

	const expectRefused = async (res: Response, code: string) => {
		expect(res.status).toBe(403);
		expect(((await res.json()) as { code?: string }).code).toBe(code);
	};
	const mintCode = async (state: string, challenge: string) => {
		const result = await mobileDeepLinkFor({ state, challenge }, browserHeaders());
		if (result.kind !== "ok") throw new Error(`no code minted: ${result.kind}`);
		return deepLinkParams(result.deepLink).get("code");
	};

	afterAll(async () => {
		await db.delete(user).where(eq(user.email, email));
		await db.delete(verification).where(like(verification.identifier, "mobile-handoff:%"));
	});

	describe("redirect targets", () => {
		test.each([
			"lesefluss://x",
			"lesefluss://auth-callback",
			"capacitor://localhost",
			"capacitor://localhost.evil",
			"https://localhost.evil",
		])("refuses a password reset that would send its token to %s", async (redirectTo) => {
			const before = sentLinks.length;
			const res = await send("/request-password-reset", {
				origin: base,
				body: { email, redirectTo },
			});
			await expectRefused(res, "INVALID_REDIRECT_URL");
			expect(sentLinks.length).toBe(before);
		});

		test("refuses a verification mail that would redirect to a custom scheme", async () => {
			const before = sentLinks.length;
			const res = await send("/send-verification-email", {
				origin: base,
				body: { email, callbackURL: "lesefluss://x" },
			});
			await expectRefused(res, "INVALID_CALLBACK_URL");
			expect(sentLinks.length).toBe(before);
		});

		test("refuses the reset link's callback to a custom scheme", async () => {
			const res = await send("/reset-password/some-token?callbackURL=lesefluss://x", {});
			expect(res.headers.get("location")).toBeNull();
			await expectRefused(res, "INVALID_CALLBACK_URL");
		});

		test("refuses a verification link that would redirect to a custom scheme", async () => {
			const res = await send("/verify-email?token=t&callbackURL=lesefluss://x", {});
			await expectRefused(res, "INVALID_CALLBACK_URL");
		});

		test("still sends the app's reset request to the website's own page", async () => {
			const before = sentLinks.length;
			const res = await send("/request-password-reset", {
				origin: APP_ORIGIN,
				body: { email, redirectTo: "/reset-password" },
			});
			expect(res.status).toBe(200);
			expect(sentLinks.length).toBe(before + 1);
			expect(sentLinks.at(-1)).toMatch(
				new RegExp(`^${base}/api/auth/reset-password/[^?]+\\?callbackURL=%2Freset-password$`),
			);
		});

		test("refuses a request from a custom-scheme origin", async () => {
			const res = await send("/sign-in/email", {
				origin: "lesefluss://",
				body: { email, password },
			});
			await expectRefused(res, "INVALID_ORIGIN");
		});
	});

	describe("hand-over to the app", () => {
		test("refuses a signed-in browser sent without the app's state", async () => {
			const { challenge } = pkcePair();
			const refused = { kind: "refused", reason: "request" };
			expect(await mobileDeepLinkFor({}, browserHeaders())).toEqual(refused);
			expect(await mobileDeepLinkFor({ challenge }, browserHeaders())).toEqual(refused);
			expect(await mobileDeepLinkFor({ state: "s", challenge: "short" }, browserHeaders())).toEqual(
				refused,
			);
		});

		test("refuses an app this server does not serve", async () => {
			expect(await mobileDeepLinkFor({ state: "s", app: "evil" }, browserHeaders())).toEqual({
				kind: "refused",
				reason: "app",
			});
		});

		test("sends a signed-out browser to sign in first", async () => {
			expect(await mobileDeepLinkFor({ state: "s" }, new Headers())).toEqual({
				kind: "signed-out",
			});
		});

		test.each([
			"cross-site",
			"same-site",
			"same-origin",
			"",
		])("asks before handing over when another page (sec-fetch-site %j) sent the browser here", async (fetchSite) => {
			const credentials = async () =>
				(
					await db
						.select()
						.from(verification)
						.where(like(verification.identifier, "mobile-handoff:%"))
				).length +
				(
					await db
						.select()
						.from(session)
						.innerJoin(user, eq(session.userId, user.id))
						.where(eq(user.email, email))
				).length;
			const before = await credentials();
			const headers = browserHeaders(fetchSite);
			if (!fetchSite) headers.delete("sec-fetch-site");
			const { challenge } = pkcePair();
			expect(await mobileDeepLinkFor({ state: "s", challenge }, headers)).toEqual({
				kind: "confirm",
				email,
			});
			expect(await mobileDeepLinkFor({ state: "s" }, headers)).toEqual({
				kind: "confirm",
				email,
			});
			expect(await credentials()).toBe(before);
		});

		test("hands over after the user's tap", async () => {
			const { challenge } = pkcePair();
			const result = await mobileDeepLinkFor(
				{ state: "s", challenge },
				browserHeaders("cross-site"),
				{ confirmed: true },
			);
			const deepLink = result.kind === "ok" ? result.deepLink : "";
			expect(deepLink.startsWith(`${new URL(base).origin}/auth/app-callback#code=`)).toBe(true);
			const params = deepLinkParams(deepLink);
			expect(params.get("code")).toBeTruthy();
			expect(params.has("token")).toBe(false);
		});

		test("asks after a login that another page sent the browser to", async () => {
			const { challenge } = pkcePair();
			const search = { state: "s", challenge };
			const signedOut = new Headers({ "sec-fetch-site": "cross-site" });
			expect(await mobileDeepLinkFor(search, signedOut)).toEqual({ kind: "signed-out" });
			expect(await mobileDeepLinkFor(search, browserHeaders("same-origin"))).toEqual({
				kind: "confirm",
				email,
			});
		});

		test("hands over after the login detour of a flow the app's Custom Tab marked", async () => {
			const { challenge } = pkcePair();
			const search = { state: "s5", challenge };
			const marked = (mark: string) => {
				const headers = browserHeaders("cross-site");
				headers.set("cookie", `${headers.get("cookie")}; ${MOBILE_FLOW_COOKIE}=${mark}`);
				return headers;
			};
			const result = await mobileDeepLinkFor(search, marked(mobileFlowMark(search)));
			expect(result.kind).toBe("ok");
			const other = mobileFlowMark({ state: "s5", challenge: pkcePair().challenge });
			expect((await mobileDeepLinkFor(search, marked(other))).kind).toBe("confirm");
		});

		test("gives the 3.0 app a code that only its verifier redeems, once, for a new session", async () => {
			const { verifier, challenge } = pkcePair();
			const result = await mobileDeepLinkFor({ state: "s1", challenge }, browserHeaders());
			expect(result.kind).toBe("ok");
			const deepLink = result.kind === "ok" ? result.deepLink : "";
			expect(deepLink.startsWith(`${new URL(base).origin}/auth/app-callback#`)).toBe(true);
			expect(new URL(deepLink).search).toBe("");
			const params = deepLinkParams(deepLink);
			expect(params.get("state")).toBe("s1");
			expect(params.has("token")).toBe(false);
			expect(deepLink).not.toContain(browserToken);

			const res = await exchange(params.get("code"), verifier);
			expect(res.status).toBe(200);
			const { token } = (await res.json()) as { token: string };
			expect(token).not.toBe(browserToken);
			expect(await sessionEmail(token)).toBe(email);

			expect((await exchange(params.get("code"), verifier)).status).toBe(400);
		});

		test("burns the code on a wrong verifier", async () => {
			const { verifier, challenge } = pkcePair();
			const code = await mintCode("s2", challenge);
			expect((await exchange(code, pkcePair().verifier)).status).toBe(400);
			expect((await exchange(code, verifier)).status).toBe(400);
		});

		test("refuses an expired code", async () => {
			const { verifier, challenge } = pkcePair();
			const code = await mintCode("s3", challenge);
			const identifier = `mobile-handoff:${createHash("sha256")
				.update(code ?? "")
				.digest("hex")}`;
			await db
				.update(verification)
				.set({ expiresAt: new Date(Date.now() - 1000) })
				.where(eq(verification.identifier, identifier));
			expect((await exchange(code, verifier)).status).toBe(400);
		});

		test("cannot mint a code over HTTP", async () => {
			const { challenge } = pkcePair();
			const res = await send("/mobile-handoff/code", {
				origin: base,
				headers: { cookie: browserCookie },
				body: { challenge },
			});
			expect(res.status).toBe(404);
		});

		test("still hands the released 2.2 app, which sends no challenge, a session token of its own", async () => {
			const result = await mobileDeepLinkFor({ state: "legacy" }, browserHeaders());
			expect(result.kind).toBe("ok");
			const params = deepLinkParams(result.kind === "ok" ? result.deepLink : "");
			expect(params.get("state")).toBe("legacy");
			const token = params.get("token") ?? "";
			expect(token).not.toBe("");
			expect(token).not.toBe(browserToken);
			expect(await sessionEmail(token)).toBe(email);
		});

		test("refuses the 2.2 hand-over once it is switched off", async () => {
			vi.stubEnv("LESEFLUSS_LEGACY_MOBILE_TOKEN", "off");
			try {
				expect(await mobileDeepLinkFor({ state: "legacy" }, browserHeaders())).toEqual({
					kind: "refused",
					reason: "app",
				});
				const { challenge } = pkcePair();
				const result = await mobileDeepLinkFor({ state: "s4", challenge }, browserHeaders());
				expect(result.kind).toBe("ok");
			} finally {
				vi.unstubAllEnvs();
			}
		});
	});
});
