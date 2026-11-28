import { expect, test } from "@playwright/test";
import { appWindow, closeApp, type LaunchedApp, launchApp } from "../helpers/launch";

let launched: LaunchedApp;
test.beforeAll(async () => {
	launched = await launchApp();
});
test.afterAll(async () => {
	await closeApp(launched);
});

test("loads the app from app://localhost and reaches the library", async () => {
	const page = await appWindow(launched.app);
	expect(page.url()).toMatch(/^app:\/\/localhost\//);
	await page.getByRole("button", { name: "Skip setup" }).click({ timeout: 30_000 });
	await expect(page.getByRole("heading", { name: "Library" }).first()).toBeVisible();
});

test("a request to the sync server leaves as app://localhost and passes CORS when the server allows it", async () => {
	const page = await appWindow(launched.app);
	const origins: (string | undefined)[] = [];
	await page.route("https://lesefluss.app/api/latest-version", (route) => {
		const origin = route.request().headers().origin;
		origins.push(origin);
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			headers: origin === "app://localhost" ? { "access-control-allow-origin": origin } : {},
			body: JSON.stringify({ version: "3.1.0" }),
		});
	});
	const body = await page.evaluate(async () =>
		(await fetch("https://lesefluss.app/api/latest-version")).json(),
	);
	expect(origins).toEqual(["app://localhost"]);
	expect(body).toEqual({ version: "3.1.0" });
	await page.unroute("https://lesefluss.app/api/latest-version");
});

test("serves the app's own content security policy", async () => {
	const page = await appWindow(launched.app);
	const csp = await page.evaluate(async () =>
		(await fetch("/")).headers.get("content-security-policy"),
	);
	expect(csp).toContain("connect-src 'self' original: https://lesefluss.app");
	expect(csp).toContain("object-src 'none'");
});

test("gives the page no Node: no require, no process, only the bridge", async () => {
	const page = await appWindow(launched.app);
	const globals = await page.evaluate(() => ({
		require: typeof (window as unknown as { require?: unknown }).require,
		process: typeof (window as unknown as { process?: unknown }).process,
		module: typeof (window as unknown as { module?: unknown }).module,
		bridge: typeof (window as unknown as { __LESEFLUSS_DESKTOP__?: unknown }).__LESEFLUSS_DESKTOP__,
	}));
	expect(globals).toEqual({
		require: "undefined",
		process: "undefined",
		module: "undefined",
		bridge: "object",
	});
	const prefs = await launched.app.evaluate(
		() =>
			(globalThis as typeof globalThis & { __LESEFLUSS_E2E__?: { webPreferences: unknown[] } })
				.__LESEFLUSS_E2E__?.webPreferences[0],
	);
	expect(prefs).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false });
});

test("draws its own title bar with the window buttons", async () => {
	const page = await appWindow(launched.app);
	const frame = await page.evaluate(
		() =>
			(window as unknown as { __LESEFLUSS_DESKTOP__: { window: { frame: unknown } } })
				.__LESEFLUSS_DESKTOP__.window.frame,
	);
	if (process.platform === "linux" && !/hyprland/i.test(process.env.XDG_CURRENT_DESKTOP ?? "")) {
		expect(frame).toEqual({ frame: "custom", controls: "all" });
		await expect(page.getByRole("button", { name: "Minimize" })).toBeVisible();
	}
	await expect(page.getByRole("button", { name: "Close" })).toBeVisible();
});
