import { type ElectronApplication, expect, type Page } from "@playwright/test";
import { externalOpens } from "./launch";

export const SYNC = "https://lesefluss.app";
export const TOKEN = "e2e-desktop-session-5c1d";
export const ACCOUNT = "reader@example.com";

const CORS = {
	"Access-Control-Allow-Origin": "app://localhost",
	"Access-Control-Allow-Credentials": "true",
	"Access-Control-Allow-Headers": "authorization, content-type",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

export type Exchange = { code: string; verifier: string };

/**
 * A stand-in account server: the code exchange and the device grant (approved on the
 * second poll) hand out TOKEN; everything else is down, never 401. Install it before
 * the app makes its first sync request, or that request leaves the machine.
 */
export async function fakeSyncServer(page: Page) {
	const exchanges: Exchange[] = [];
	const signOuts: string[] = [];
	let polls = 0;
	await page.route(`${SYNC}/**`, async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
		const json = (body: unknown, status = 200) =>
			route.fulfill({
				status,
				headers: CORS,
				contentType: "application/json",
				body: JSON.stringify(body),
			});
		switch (url.pathname) {
			case "/api/auth/mobile-handoff/exchange":
				exchanges.push(request.postDataJSON() as Exchange);
				return json({ token: TOKEN });
			case "/api/auth/device/code":
				return json({
					device_code: "device-secret",
					user_code: "ABCD2345",
					verification_uri_complete: `${SYNC}/link?code=ABCD2345`,
					expires_in: 600,
					interval: 1,
				});
			case "/api/auth/device/token":
				polls += 1;
				return polls > 1
					? json({ access_token: TOKEN })
					: json({ error: "authorization_pending" }, 400);
			case "/api/auth/get-session":
				return json({ user: { email: ACCOUNT } });
			case "/api/auth/sign-out":
				signOuts.push(request.headers().authorization ?? "");
				return json({ success: true });
		}
		return route.fulfill({ status: 503, headers: CORS, body: "" });
	});
	return { exchanges, signOuts, polls: () => polls };
}

export async function openCloudSync(page: Page): Promise<void> {
	await page.getByRole("link", { name: "Settings" }).first().click();
	await page
		.getByRole("link", { name: /Lesefluss cloud/ })
		.first()
		.click();
}

/** What the browser does at the end of the sign-in: the OS hands lesefluss:// to the running app. */
export function returnFromBrowser(app: ElectronApplication, url: string): Promise<void> {
	return app.evaluate(({ app }, link) => {
		app.emit("second-instance", {}, ["/usr/bin/lesefluss", link], "");
	}, url);
}

export async function browserSignInUrl(app: ElectronApplication): Promise<URL> {
	let opened: string | undefined;
	await expect
		.poll(async () => {
			opened = (await externalOpens(app)).find((url) => url.includes("/auth/mobile-callback?"));
			return opened;
		})
		.toBeTruthy();
	return new URL(opened as string);
}

/** Browser sign-in from the Lesefluss cloud page, with the website's hand-back simulated. */
export async function signInThroughBrowser(app: ElectronApplication, page: Page): Promise<void> {
	await page.getByRole("button", { name: /Continue in your browser/ }).click();
	const state = (await browserSignInUrl(app)).searchParams.get("state");
	await returnFromBrowser(app, `lesefluss://auth-callback?code=one-time-code&state=${state}`);
	await expect(page.getByText(ACCOUNT).first()).toBeVisible();
}
