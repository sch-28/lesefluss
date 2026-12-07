import { expect, type Page, test } from "@playwright/test";
import { MIN_CHROMIUM } from "../../../packages/core/src/engine-support";

const notice = "#engine-notice";

/** Telemetry posts, which only a build with a sync URL sends. */
function recordTelemetry(page: Page) {
	const posts: unknown[] = [];
	page.on("request", (req) => {
		if (req.url().endsWith("/api/telemetry") && req.method() === "POST") {
			posts.push(req.postDataJSON());
		}
	});
	return posts;
}

const buildSendsTelemetry = (page: Page) =>
	page.evaluate(async () => {
		const check = document.head.querySelector<HTMLScriptElement>("script[src*='engine-check']");
		if (!check) throw new Error("no engine check script in <head>");
		return (await (await fetch(check.src)).text()).includes("/api/telemetry");
	});

/** What a pre-111 Chromium answers; the rest of the engine stays modern. */
const withoutOklch = (page: Page) =>
	page.addInitScript(() => {
		const supports = CSS.supports.bind(CSS);
		CSS.supports = ((condition: string, value?: string) => {
			if (value === undefined) return supports(condition);
			return value.startsWith("oklch") ? false : supports(condition, value);
		}) as typeof CSS.supports;
	});

test("an engine without oklch() gets the WebView notice instead of a broken app", async ({
	page,
}) => {
	await withoutOklch(page);
	// The Android app's WebView has Capacitor's bridge before any page script runs.
	await page.addInitScript(() => {
		(window as unknown as { androidBridge: unknown }).androidBridge = { postMessage() {} };
	});
	await page.route("**/api/telemetry", (route) => route.fulfill({ status: 200, body: "{}" }));
	const posts = recordTelemetry(page);
	await page.goto("/");

	await expect(page.locator(notice)).toBeVisible();
	await expect(page.locator(notice)).toContainText(`WebView ${MIN_CHROMIUM} or newer`);
	await expect(page.locator(`${notice} [data-platform="android"]`)).toBeVisible();
	await expect(page.locator(`${notice} [data-platform="web"]`)).toBeHidden();
	const chromium = (await page.evaluate(() => navigator.userAgent)).match(/Chrome\/(\d+)/)?.[1];
	await expect(page.locator("[data-engine-version]")).toHaveText(chromium ?? "unknown");

	// The app never starts: no web database, nothing rendered.
	await page.waitForTimeout(1500);
	await expect(page.locator("jeep-sqlite")).toHaveCount(0);
	await expect(page.locator("#root")).toBeEmpty();
	if (await buildSendsTelemetry(page)) {
		expect(posts).toEqual([
			expect.objectContaining({ type: "webview_unsupported", webview: chromium }),
		]);
	}
});

test("a browser or the desktop app gets the browser notice, never the Android WebView one", async ({
	page,
}) => {
	await withoutOklch(page);
	await page.goto("/");
	await expect(page.locator(`${notice} [data-platform="web"]`)).toBeVisible();
	await expect(page.locator(`${notice} [data-platform="android"]`)).toBeHidden();
});

test("a supported engine starts the app without any engine notice in the page", async ({
	page,
}) => {
	await page.goto("/");
	await expect(page.locator("#root")).not.toBeEmpty();
	await expect(page.locator(notice)).toHaveCount(0);
});
