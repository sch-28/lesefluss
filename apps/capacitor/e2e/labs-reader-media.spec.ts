import { deflateSync } from "node:zlib";
import { buildEpubBuffer } from "@lesefluss/book-import/test-fixtures/build-epub";
import type { DictionaryLookupResponse } from "@lesefluss/core";
import { expect, type Page, test } from "@playwright/test";
import { importEpubViaFilePicker, openBookFromLibrary, resetStorage } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/** A solid 320x200 PNG, so the figure has an intrinsic size worth checking and room to tap. */
function solidPng(width: number, height: number): string {
	const crcTable = Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const crc = (buf: Buffer) => {
		let c = 0xffffffff;
		for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
		const out = Buffer.alloc(body.length + 8);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc(body), body.length + 4);
		return out;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2, 0, 0, 0], 8);
	const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x58)]);
	const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", pixels),
		chunk("IEND", Buffer.alloc(0)),
	]).toString("base64");
}
const filler = (tag: string) => Array.from({ length: 40 }, (_, i) => `${tag}${i}`).join(" ");
const HREF = "https://example.com/docs";

async function openOnNewReader(page: Page) {
	await resetStorage(page);
	const title = "Coast Book";
	const buffer = await buildEpubBuffer({
		title,
		chapters: [
			{
				id: "c1",
				href: "c1.xhtml",
				title: "One",
				body: `<p>Read the <a href="${HREF}">documentation</a> about the lighthouse now. ${filler("alpha")}</p>
<figure><img src="images/map.png" alt="Map of the coast"/><figcaption>The coast</figcaption></figure>
<p>${filler("omega")}</p>`,
			},
		],
		images: [{ href: "images/map.png", base64: solidPng(320, 200), mediaType: "image/png" }],
	});
	await importEpubViaFilePicker(page, { buffer, fileName: "coast.epub", title });
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});
	await openBookFromLibrary(page, title);
	await expect(page.locator("[data-testid=labs-reader-text][data-layout]")).toBeVisible();
	await expect(page.locator("[data-testid=labs-reader-text] .lf-link")).toBeVisible();
}

/** What a test can tell of the reading position from outside: the saved row, the save requests and the scroll. */
async function positionMark(page: Page) {
	const row = await reader.savedRow(page, reader.bookIdFromUrl(page));
	return {
		word: row?.wordPosition ?? null,
		saves: await reader.saveRequestCount(page),
		top: await page
			.locator("[data-testid=labs-reader-text] [tabindex]")
			.first()
			.evaluate((el) => el.scrollTop),
	};
}

test("a lookup opens the dictionary for the word, and closing it leaves the position unchanged", async ({
	page,
}) => {
	await openOnNewReader(page);
	const asked: string[] = [];
	await page.route(
		(url) => url.pathname === "/dictionary",
		async (route, request) => {
			asked.push(new URL(request.url()).searchParams.get("w") ?? "");
			const body: DictionaryLookupResponse = {
				query: "lighthouse",
				requested: "en",
				chain: ["en"],
				entry: null,
				lemma: null,
				attribution: { source: "Wiktionary", license: "CC BY-SA 4.0", url: "https://example.org" },
			};
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify(body),
			});
		},
	);
	const before = await positionMark(page);
	// The reader keeps its own selection (LESE-274): a platform range alone opens no toolbar.
	const box = await page.evaluate(() => {
		const host = document.querySelector("[data-testid=labs-reader-text]");
		const walker = document.createTreeWalker(host as Node, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const at = node.textContent?.indexOf("lighthouse") ?? -1;
			if (at < 0) continue;
			const range = document.createRange();
			range.setStart(node, at);
			range.setEnd(node, at + "lighthouse".length);
			const r = range.getBoundingClientRect();
			return { left: r.left, right: r.right, y: (r.top + r.bottom) / 2 };
		}
		throw new Error('no "lighthouse" in the reader');
	});
	await page.mouse.move(box.left + 1, box.y);
	await page.mouse.down();
	await page.mouse.move(box.right - 1, box.y, { steps: 4 });
	await page.mouse.up();
	await page.getByRole("button", { name: "Look up", exact: true }).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("lighthouse");
	expect(asked).toContain("lighthouse");
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	expect(await positionMark(page)).toEqual(before);
});

test("an external link opens outside the reader and saves no position", async ({ page }) => {
	await openOnNewReader(page);
	const before = await positionMark(page);
	const popup = page.waitForEvent("popup").catch(() => null);
	await page.locator("[data-testid=labs-reader-text] a.lf-link").click();
	await reader.waitForLinkOpen(page, `${HREF}`);
	await (await popup)?.close();
	await page.waitForTimeout(600);
	expect(await positionMark(page)).toEqual(before);
	await expect(page).toHaveURL(/\/tabs\/reader\//);
});

test("a figure tap opens it full screen, and closing comes back to the same word", async ({
	page,
}) => {
	await openOnNewReader(page);
	const figure = page.locator("[data-testid=labs-reader-text] img.lf-image");
	await expect(figure).toHaveAttribute("draggable", "false");
	expect(
		await figure.evaluate((img) => [img.getAttribute("width"), img.getAttribute("height")]),
	).toEqual(["320", "200"]);
	const before = await positionMark(page);
	await figure.click();
	const zoom = page.getByTestId("labs-image-zoom");
	await expect(zoom).toBeVisible();
	await expect(zoom.locator("img")).toHaveAttribute("draggable", "false");
	await page.keyboard.press("Escape");
	await expect(zoom).toHaveCount(0);
	await expect(
		page.locator("[data-testid=labs-reader-text] [tabindex]").first(),
		"keys page the book again: the focus is back on it (LESE-242)",
	).toBeFocused();
	await page.waitForTimeout(600);
	expect(await positionMark(page)).toEqual(before);
});

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	async function openContents(page: Page) {
		await page.getByRole("button", { name: "More actions" }).tap();
		await page.getByRole("button", { name: "Contents and annotations" }).tap();
		await expect(page.getByRole("dialog", { name: "Contents and annotations" })).toBeVisible();
	}

	test("the first tap after a sheet closes does what it would do otherwise (LESE-236)", async ({
		page,
	}) => {
		await openOnNewReader(page);
		await openContents(page);
		await page.getByRole("button", { name: "Close" }).tap();
		// Read while the sheet still animates out: until it was gone the page took no taps.
		const inert = await page.evaluate(() => {
			const overlay = document.querySelector("[data-slot=drawer-overlay]");
			return {
				page: document.body.style.pointerEvents,
				closingOverlay: overlay ? getComputedStyle(overlay).pointerEvents : "none",
			};
		});
		expect(inert).toEqual({ page: "", closingOverlay: "none" });
		const appearance = page.getByRole("button", { name: "Appearance" });
		const box = await appearance.boundingBox();
		if (!box) throw new Error("no Appearance button");
		// At its spot and at once: locator.tap would wait until the page takes taps again.
		await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
		await expect(appearance).toHaveAttribute("aria-expanded", "true");
	});

	test("a tap on the dim over the text closes the sheet and neither turns nor saves (LESE-236)", async ({
		page,
	}) => {
		await openOnNewReader(page);
		const before = await positionMark(page);
		await openContents(page);
		await page.touchscreen.tap(195, 200);
		await expect(page.getByRole("dialog", { name: "Contents and annotations" })).toHaveCount(0);
		await page.waitForTimeout(600);
		expect(await positionMark(page)).toEqual(before);
	});
});
