// @vitest-environment node
//
// Redirect and app hand-over checks through better-auth's own handler against
// a real Postgres database (LESE-249). Skipped when DATABASE_URL is unset.
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { DEVICE_LINK_CLIENT_ID, DEVICE_LINK_GRANT_TYPE } from "@lesefluss/core";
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
// The desktop window's origin (LESE-126.5): allowed for CORS, never trusted for redirects.
const DESKTOP_ORIGIN = "app://localhost";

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
	const { decideDeviceLinkRequest } = await import("./device-link");
	const { extensionCallbackFor } = await import("./extension-handoff");
	const { HANDOFF_MINT_LIMIT } = await import("./mobile-handoff");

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
	const exchange = (code: string | null, verifier: string | undefined, origin = APP_ORIGIN) =>
		send("/mobile-handoff/exchange", { origin, body: { code, verifier } });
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

	/** A browser signed in on its own session, apart from the shared one. */
	const signInBrowser = async (as = email) => {
		const res = await send("/sign-in/email", { origin: APP_ORIGIN, body: { email: as, password } });
		expect(res.status).toBe(200);
		const cookie = res.headers
			.getSetCookie()
			.map((c) => c.split(";")[0])
			.join("; ");
		const { token } = (await res.json()) as { token: string };
		return { headers: new Headers({ cookie, "sec-fetch-site": "none" }), token };
	};
	const otherEmails: string[] = [];

	afterAll(async () => {
		for (const other of otherEmails) await db.delete(user).where(eq(user.email, other));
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
			DESKTOP_ORIGIN,
			`${DESKTOP_ORIGIN}/reset-password`,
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
			expect(result.kind === "ok" && result.handoverCode).toBe(`${params.get("code")}.s1`);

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
			expect(result.kind === "ok" && result.handoverCode).toBeUndefined();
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
	// The desktop's exchange and device calls are plain cross-origin fetches without a
	// cookie, so better-auth runs no origin check on them: they pass from app://localhost
	// because nothing trusts that origin, not because something does.
	describe("desktop sign-in (LESE-126.5)", () => {
		test("always asks before handing the desktop a code: any local program can open this page", async () => {
			const { challenge } = pkcePair();
			const search = { state: "d0", challenge, app: "desktop" };
			const confirm = { kind: "confirm", email };
			expect(await mobileDeepLinkFor(search, browserHeaders("none"))).toEqual(confirm);
			const marked = browserHeaders("none");
			marked.set(
				"cookie",
				`${marked.get("cookie")}; ${MOBILE_FLOW_COOKIE}=${mobileFlowMark(search)}`,
			);
			expect(await mobileDeepLinkFor(search, marked)).toEqual(confirm);
		});

		test("gives the desktop a lesefluss:// code that only its verifier redeems, from its own window, for a new session", async () => {
			const { verifier, challenge } = pkcePair();
			const result = await mobileDeepLinkFor(
				{ state: "d1", challenge, app: "desktop" },
				browserHeaders(),
				{ confirmed: true },
			);
			const deepLink = result.kind === "ok" ? result.deepLink : "";
			expect(deepLink.startsWith("lesefluss://auth-callback?code=")).toBe(true);
			const params = deepLinkParams(deepLink);
			expect(params.get("state")).toBe("d1");
			expect(params.has("token")).toBe(false);
			expect(deepLink).not.toContain(browserToken);

			const res = await exchange(params.get("code"), verifier, DESKTOP_ORIGIN);
			expect(res.status).toBe(200);
			const { token } = (await res.json()) as { token: string };
			expect(token).not.toBe(browserToken);
			expect(await sessionEmail(token)).toBe(email);
			expect((await exchange(params.get("code"), verifier, DESKTOP_ORIGIN)).status).toBe(400);
		});

		test("an app that caught the link cannot redeem the code, and the desktop's own try then fails too", async () => {
			const { verifier, challenge } = pkcePair();
			const result = await mobileDeepLinkFor(
				{ state: "d2", challenge, app: "desktop" },
				browserHeaders(),
				{ confirmed: true },
			);
			const code = deepLinkParams(result.kind === "ok" ? result.deepLink : "").get("code");
			expect(code).toBeTruthy();
			expect((await exchange(code, undefined)).status).toBe(400);
			expect((await exchange(code, pkcePair().verifier)).status).toBe(400);
			expect((await exchange(code, verifier, DESKTOP_ORIGIN)).status).toBe(400);
		});

		test("refuses the desktop without a challenge: it never gets a bare token", async () => {
			expect(await mobileDeepLinkFor({ state: "d3", app: "desktop" }, browserHeaders())).toEqual({
				kind: "refused",
				reason: "app",
			});
		});

		test("the desktop window signs in with email and password for a new bearer session (LESE-387)", async () => {
			const res = await send("/sign-in/email", {
				origin: DESKTOP_ORIGIN,
				body: { email, password },
			});
			expect(res.status).toBe(200);
			const { token } = (await res.json()) as { token: string };
			expect(token).not.toBe(browserToken);
			expect(await sessionEmail(token)).toBe(email);
		});

		test("the desktop window's password sign-in takes no redirect target", async () => {
			for (const target of [
				{ callbackURL: `${DESKTOP_ORIGIN}/x` },
				{ callbackURL: "/library" },
				{ errorCallbackURL: `${DESKTOP_ORIGIN}/x` },
				{ newUserCallbackURL: `${DESKTOP_ORIGIN}/x` },
				{ redirectTo: `${DESKTOP_ORIGIN}/x` },
			]) {
				const res = await send("/sign-in/email", {
					origin: DESKTOP_ORIGIN,
					body: { email, password, ...target },
				});
				await expectRefused(res, "INVALID_CALLBACK_URL");
			}
		});

		test("the desktop window's origin stays untrusted for a reset link and a sign-up", async () => {
			await expectRefused(
				await send("/request-password-reset", {
					origin: DESKTOP_ORIGIN,
					body: { email, redirectTo: `${DESKTOP_ORIGIN}/reset-password` },
				}),
				"INVALID_REDIRECT_URL",
			);
			await expectRefused(
				await send("/sign-up/email", {
					origin: DESKTOP_ORIGIN,
					body: { email: `x-${email}`, password, name: "x" },
				}),
				"INVALID_ORIGIN",
			);
		});

		test("the phone sign-in runs from the desktop window: code, approval on the phone, session", async () => {
			const issued = await send("/device/code", {
				origin: DESKTOP_ORIGIN,
				body: { client_id: DEVICE_LINK_CLIENT_ID },
			});
			expect(issued.status).toBe(200);
			const grant = (await issued.json()) as { device_code: string; user_code: string };
			const poll = () =>
				send("/device/token", {
					origin: DESKTOP_ORIGIN,
					body: {
						grant_type: DEVICE_LINK_GRANT_TYPE,
						device_code: grant.device_code,
						client_id: DEVICE_LINK_CLIENT_ID,
					},
				});
			await expect(
				decideDeviceLinkRequest(grant.user_code, "approve", new Headers({ cookie: browserCookie })),
			).resolves.toBe("approved");
			const res = await poll();
			expect(res.status).toBe(200);
			const { access_token } = (await res.json()) as { access_token: string };
			expect(access_token).not.toBe(browserToken);
			expect(await sessionEmail(access_token)).toBe(email);
		});
	});
	describe("one-time code binding and limits (LESE-392)", () => {
		test("a code dies with the browser session that minted it", async () => {
			const browser = await signInBrowser();
			const { verifier, challenge } = pkcePair();
			const result = await mobileDeepLinkFor({ state: "b1", challenge }, browser.headers);
			const code = deepLinkParams(result.kind === "ok" ? result.deepLink : "").get("code");
			expect(code).toBeTruthy();
			await db.delete(session).where(eq(session.token, browser.token));
			expect((await exchange(code, verifier)).status).toBe(400);
		});

		test("a code from a session that is still live redeems as before", async () => {
			const browser = await signInBrowser();
			const { verifier, challenge } = pkcePair();
			const result = await mobileDeepLinkFor({ state: "b2", challenge }, browser.headers);
			const code = deepLinkParams(result.kind === "ok" ? result.deepLink : "").get("code");
			expect((await exchange(code, verifier)).status).toBe(200);
		});

		test("an admin's impersonation session hands nothing to an app", async () => {
			const browser = await signInBrowser();
			await db
				.update(session)
				.set({ impersonatedBy: "some-admin" })
				.where(eq(session.token, browser.token));
			const refused = { kind: "refused", reason: "request" };
			const { challenge } = pkcePair();
			expect(await mobileDeepLinkFor({ state: "b3", challenge }, browser.headers)).toEqual(refused);
			expect(await mobileDeepLinkFor({ state: "b4" }, browser.headers)).toEqual(refused);
		});

		test("minting is limited per account, codes and legacy sessions together", async () => {
			const other = `test-mobile-limit-${randomUUID().slice(0, 8)}@example.com`;
			otherEmails.push(other);
			expect(
				(
					await send("/sign-up/email", {
						origin: base,
						body: { email: other, password, name: "L" },
					})
				).status,
			).toBe(200);
			await db.update(user).set({ emailVerified: true }).where(eq(user.email, other));
			const browser = await signInBrowser(other);
			for (let i = 0; i < HANDOFF_MINT_LIMIT.max - 1; i++) {
				const result = await mobileDeepLinkFor(
					{ state: `l${i}`, challenge: pkcePair().challenge },
					browser.headers,
				);
				expect(result.kind).toBe("ok");
			}
			expect((await mobileDeepLinkFor({ state: "legacy" }, browser.headers)).kind).toBe("ok");
			expect(
				await mobileDeepLinkFor(
					{ state: "over", challenge: pkcePair().challenge },
					browser.headers,
				),
			).toEqual({ kind: "refused", reason: "request" });
			// Another account is not held back by this one's hand-overs.
			expect((await mintCode("free", pkcePair().challenge))?.length).toBeGreaterThan(0);
		});
	});

	describe("extension sign-in (LESE-392)", () => {
		const REDIRECT = `https://${"a".repeat(32)}.chromiumapp.org/`;
		const callbackParams = (url: string) => {
			expect(url.startsWith(`${REDIRECT}#`)).toBe(true);
			return new URLSearchParams(new URL(url).hash.slice(1));
		};

		test("gives an extension that sent a challenge a code only its verifier redeems", async () => {
			const { verifier, challenge } = pkcePair();
			const result = await extensionCallbackFor(
				{ redirectUri: REDIRECT, state: "e1", challenge },
				browserHeaders("cross-site"),
			);
			const params = callbackParams(result.kind === "ok" ? result.callbackUrl : "");
			expect(params.get("state")).toBe("e1");
			expect(params.has("token")).toBe(false);
			const code = params.get("code");
			expect(
				(await exchange(code, pkcePair().verifier, `chrome-extension://${"a".repeat(32)}`)).status,
			).toBe(400);

			const again = await extensionCallbackFor(
				{ redirectUri: REDIRECT, state: "e2", challenge },
				browserHeaders("cross-site"),
			);
			const fresh = callbackParams(again.kind === "ok" ? again.callbackUrl : "").get("code");
			const res = await exchange(fresh, verifier, `chrome-extension://${"a".repeat(32)}`);
			expect(res.status).toBe(200);
			const { token } = (await res.json()) as { token: string };
			expect(token).not.toBe(browserToken);
			expect(await sessionEmail(token)).toBe(email);
		});

		test("gives the released extension, which sends no challenge, a session of its own, never the browser's", async () => {
			const result = await extensionCallbackFor(
				{ redirectUri: REDIRECT, state: "e3" },
				browserHeaders("cross-site"),
			);
			const params = callbackParams(result.kind === "ok" ? result.callbackUrl : "");
			expect(params.get("state")).toBe("e3");
			const token = params.get("token") ?? "";
			expect(token).not.toBe("");
			expect(token).not.toBe(browserToken);
			expect(await sessionEmail(token)).toBe(email);
		});

		test("refuses a redirect that is not an extension's, or a malformed challenge", async () => {
			const error = { kind: "error" };
			for (const redirectUri of [
				null,
				"https://evil.example/",
				"https://x.chromiumapp.org.evil/",
			]) {
				expect(await extensionCallbackFor({ redirectUri, state: "e4" }, browserHeaders())).toEqual(
					error,
				);
			}
			expect(
				await extensionCallbackFor(
					{ redirectUri: REDIRECT, state: "e5", challenge: "short" },
					browserHeaders(),
				),
			).toEqual(error);
		});

		test("sends a signed-out browser to sign in first", async () => {
			expect(
				await extensionCallbackFor({ redirectUri: REDIRECT, state: "e6" }, new Headers()),
			).toEqual({ kind: "signed-out" });
		});
	});
});
