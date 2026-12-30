import {
	SERVER_SYNC_CAPABILITIES,
	type SyncPageMarksPage,
	type SyncPageMarksPushAnswer,
	type SyncResponse,
} from "@lesefluss/core";
import type { Page, Request } from "@playwright/test";

export const MOCK_EMAIL = "reader@example.com";
export const MOCK_SESSION_TOKEN = "e2e-session-token";

/**
 * A pull answer as a 3.0 server sends it. Without `serverCapabilities` the app
 * takes the server for an older one and pauses all sync (LESE-134.12); without
 * `serverTime` it holds every push, so "Last synced" never moves (LESE-422).
 */
export function serverSyncAnswer(answer: Partial<SyncResponse> = {}): SyncResponse {
	return {
		books: [],
		settings: null,
		series: [],
		highlights: [],
		glossaryEntries: [],
		readingSessions: [],
		contentBookIds: [],
		serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
		serverTime: Date.now(),
		...answer,
	};
}

function syncAnswerFor(request: Request) {
	if (!new URL(request.url()).pathname.endsWith("/api/sync/page-marks")) return serverSyncAnswer();
	if (request.method() === "POST")
		return { held: [], dropped: 0 } satisfies SyncPageMarksPushAnswer;
	return { marks: [], asOf: Date.now() } satisfies SyncPageMarksPage;
}

/**
 * Answers everything the app calls after a sign-in: the session check and an
 * empty library for the first sync, so the success toast fires. The dev server
 * has VITE_SYNC_URL set, so the native sign-in paths render in the browser
 * build too; nothing reaches a real server.
 */
export async function mockSessionAndSync(page: Page) {
	await page.route("**/api/auth/get-session", (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ user: { email: MOCK_EMAIL }, session: { token: MOCK_SESSION_TOKEN } }),
		}),
	);
	await page.route(/\/api\/sync(\/|\?|$)/, (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(syncAnswerFor(route.request())),
		}),
	);
	await page.route(/\/api\/social(\/|\?|$)/, (route) =>
		route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
	);
}

export async function mockPasswordSignIn(page: Page) {
	await page.route("**/api/auth/sign-in/email", async (route) => {
		const body = route.request().postDataJSON() as { email: string };
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ token: MOCK_SESSION_TOKEN, user: { email: body.email } }),
		});
	});
}

export const MOCK_USER_CODE = "ABCD2345";

/** Device-link endpoints: one code, then `pendingPolls` pending answers before the approval. */
export async function mockDeviceSignIn(page: Page, { pendingPolls = 1 } = {}) {
	await page.route("**/api/auth/device/code", (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({
				device_code: "e2e-device-code",
				user_code: MOCK_USER_CODE,
				verification_uri: "https://lesefluss.app/link",
				verification_uri_complete: `https://lesefluss.app/link?user_code=${MOCK_USER_CODE}`,
				expires_in: 600,
				interval: 1,
			}),
		}),
	);
	let polls = 0;
	await page.route("**/api/auth/device/token", (route) => {
		polls += 1;
		if (polls <= pendingPolls) {
			return route.fulfill({
				status: 400,
				contentType: "application/json",
				body: JSON.stringify({ error: "authorization_pending" }),
			});
		}
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ access_token: MOCK_SESSION_TOKEN, token_type: "Bearer" }),
		});
	});
}
