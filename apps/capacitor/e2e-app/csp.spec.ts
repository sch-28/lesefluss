import {
	buildEpubBuffer,
	strayAnchorFixture,
} from "@lesefluss/book-import/test-fixtures/build-epub";
import { buildPdf } from "@lesefluss/book-import/test-fixtures/build-pdf";
import { expect, type Page, test } from "@playwright/test";
import { resetAppStorage } from "./support/app";

// The catalog is a separate service; nothing here should depend on the real one.
test.beforeEach(async ({ page }) => {
	await page.route(/catalog\.lesefluss\.app/, (route) => route.abort());
});

type CspWindow = Window & { __csp?: string[] };

/**
 * Collects every CSP violation: from the DOM event, which names the directive,
 * and from the console, which also reports the ones a worker or frame hit.
 */
async function watchViolations(page: Page) {
	const seen: string[] = [];
	page.on("console", (msg) => {
		if (/Content Security Policy/i.test(msg.text())) seen.push(msg.text());
	});
	await page.addInitScript(() => {
		const list: string[] = [];
		(window as CspWindow).__csp = list;
		document.addEventListener("securitypolicyviolation", (e) =>
			list.push(`${e.effectiveDirective} ${e.blockedURI || "inline"} on ${location.pathname}`),
		);
	});
	/** Takes what the current page has seen; call before leaving it. */
	const drain = async () => {
		seen.push(...(await page.evaluate(() => (window as CspWindow).__csp?.splice(0) ?? [])));
		return seen;
	};
	return drain;
}

test("the /app policy allows no inline script and no plugins", async ({ page }) => {
	const res = await page.goto("/app/");
	const csp = res?.headers()["content-security-policy"] ?? "";
	const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src")) ?? "";
	expect(scriptSrc).toContain("'self'");
	expect(scriptSrc).not.toContain("'unsafe-inline'");
	expect(csp).toContain("object-src 'none'");
	expect(await page.locator("script:not([src])").count()).toBe(0);
});

test("the app runs under its CSP: import, both readers, settings, explore, social", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 1280, height: 900 });
	const drain = await watchViolations(page);
	await resetAppStorage(page);
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});

	await page.goto("/app/tabs/library");
	await expect(page.getByText("No books yet")).toBeVisible();

	// With the labs reader on, an EPUB is styled in the importer's blob: frame.
	const fixture = strayAnchorFixture();
	const title = fixture.title ?? "Stray Anchor Test";
	await page.getByRole("button", { name: "Add book" }).click();
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("menuitem", { name: /^Import file/ }).click();
	await (await chooser).setFiles({
		name: "stray-anchors.epub",
		mimeType: "application/epub+zip",
		buffer: await buildEpubBuffer(fixture),
	});
	await page.getByRole("button", { name: "Add to library" }).click({ timeout: 20_000 });
	const book = page.locator(`[data-book-title="${title}"]`);
	await expect(book).toHaveCount(1, { timeout: 20_000 });

	await book.first().click();
	await page.waitForURL(/\/app\/tabs\/reader\//);
	await expect(page.locator("[data-testid=labs-reader-text][data-layout]")).toBeVisible();
	const reader = page.url();
	await page.evaluate(() => localStorage.removeItem("lesefluss:labs-new-reader"));
	await drain();

	await page.goto(reader);
	await expect(page.locator("[data-testid=labs-reader-text]")).toHaveCount(0);
	await expect(page.getByText(title).first()).toBeVisible();
	await drain();

	for (const path of [
		"/app/tabs/settings",
		"/app/tabs/settings/reader",
		"/app/tabs/explore",
		"/app/tabs/social",
	]) {
		await page.goto(path);
		await expect(page).toHaveURL(new RegExp(`${path}$`));
		await page.waitForLoadState("networkidle");
		await drain();
	}

	expect(await drain()).toEqual([]);
});

test("a PDF imports under the /app CSP with pdf.js's worker, CMaps and wasm decoders", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const drain = await watchViolations(page);
	await resetAppStorage(page);
	const assets: string[] = [];
	page.on("response", (res) => {
		if (res.url().includes("/app/pdfjs/") && res.ok()) assets.push(res.url());
	});
	await page.goto("/app/tabs/library");
	await expect(page.getByText("No books yet")).toBeVisible();

	await page.getByRole("button", { name: "Add book" }).click();
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("menuitem", { name: /^Import file/ }).click();
	await (await chooser).setFiles({
		name: "neko.pdf",
		mimeType: "application/pdf",
		buffer: Buffer.from(buildPdf({ title: "Neko", font: "cjk", pages: [[["吾輩は猫である。"]]] })),
	});
	await page.getByRole("button", { name: "Add to library" }).click({ timeout: 20_000 });
	await expect(page.locator('[data-book-title="Neko"]')).toHaveCount(1, { timeout: 20_000 });

	const cmap = assets.find((url) => url.includes("/cmaps/"));
	expect(cmap, "the CMap came from the app's own copy").toBeDefined();
	const wasm = new URL("../wasm/openjpeg.wasm", cmap).href;
	expect(
		await page.evaluate(async (url) => {
			const res = await fetch(url);
			await WebAssembly.compile(await res.arrayBuffer());
			return res.headers.get("content-type");
		}, wasm),
	).toContain("wasm");
	expect(await drain()).toEqual([]);
});
