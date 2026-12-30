import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { authFile, LIVE_BOOK, type UserKey } from "./support/app";
import { openBook } from "./support/library";

async function openOnNewReader(browser: Browser, user: UserKey, width = 390) {
	const context = await browser.newContext({
		storageState: authFile(user),
		viewport: { width, height: width > 600 ? 800 : 844 },
	});
	const page = await context.newPage();
	await page.goto("/app/tabs/library");
	// The book arrives through the sync pull that follows sign-in.
	await expect(page.locator(`[data-book-title="${LIVE_BOOK.title}"]`)).toHaveCount(1, {
		timeout: 20_000,
	});
	await openBook(page, LIVE_BOOK.title);
	await expect(page.locator("[data-testid=reader-text][data-layout]")).toBeVisible({
		timeout: 20_000,
	});
	return { context, page };
}

/** Selects `phrase` with a mouse drag from its first to its last letter, the reader's own selection (LESE-274). */
async function selectPhrase(page: Page, phrase: string) {
	const ends = await page.evaluate((phrase) => {
		const host = document.querySelector("[data-testid=reader-text]");
		const walker = document.createTreeWalker(host as Node, NodeFilter.SHOW_TEXT);
		const letter = (node: Node, at: number) => {
			const range = document.createRange();
			range.setStart(node, at);
			range.setEnd(node, at + 1);
			const r = range.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		};
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const at = node.textContent?.indexOf(phrase) ?? -1;
			if (at < 0) continue;
			return { from: letter(node, at), to: letter(node, at + phrase.length - 1) };
		}
		throw new Error(`no "${phrase}" in the reader`);
	}, phrase);
	await page.mouse.move(ends.from.x, ends.from.y);
	await page.mouse.down();
	await page.mouse.move(ends.to.x, ends.to.y, { steps: 6 });
	await page.mouse.up();
}

/** Kept in the test's output folder, to look at the feature as users see it. */
const shoot = (page: Page, name: string) =>
	page.screenshot({ path: test.info().outputPath(`${name}.png`) });

/** Shoots once the sheet has slid in, not mid-animation. */
async function shootSheet(page: Page, sheet: Locator, name: string) {
	let last = -1;
	await expect
		.poll(async () => {
			const y = (await sheet.boundingBox())?.y ?? -1;
			const settled = y === last;
			last = y;
			return settled;
		})
		.toBe(true);
	await shoot(page, name);
}

/** What says where the reader is: the scroll offset and the progress the bar announces. */
async function readingPlace(page: Page) {
	return page.evaluate(() => ({
		scroll: document.querySelector(".lf-scroll")?.scrollTop ?? null,
		progress: document
			.querySelector("[data-testid=reader-scrub-bar] [role=slider]")
			?.getAttribute("aria-valuenow"),
	}));
}

test("a comment on a selection in the reader reaches the other member's ticks, marker and thread", async ({
	browser,
}) => {
	const cy = await openOnNewReader(browser, "cy");
	await selectPhrase(cy.page, "Paragraph 2 walks along the river");
	const toolbar = cy.page.getByRole("toolbar", { name: "Selection" });
	// Comment comes with the running buddy read, fetched from the server after the book opens; under load that outlasts 5 s.
	await expect(toolbar.getByRole("button", { name: "Comment" })).toBeVisible({ timeout: 20_000 });
	await shoot(cy.page, "1-toolbar-comment");
	await toolbar.getByRole("button", { name: "Comment" }).click();
	await expect(toolbar).toHaveCount(0);
	const composer = cy.page.getByRole("dialog", { name: "Comment on this passage" });
	await expect(composer).toContainText("Paragraph 2 walks along the river");
	await composer.getByPlaceholder("Your comment").fill("The bridge again, at dusk.");
	await shootSheet(cy.page, composer, "2-composer");
	await composer.getByRole("button", { name: "Post" }).click();
	await expect(cy.page.getByText("Comment posted.")).toBeVisible();
	await expect(composer).toHaveCount(0);

	await selectPhrase(cy.page, "Paragraph 3 walks");
	await toolbar.getByRole("button", { name: "Highlight", exact: true }).click();
	const styled = cy.page.getByRole("toolbar", { name: "Highlight" });
	await styled.getByRole("button", { name: "Share" }).click();
	const shareHighlight = cy.page.getByRole("dialog", { name: "Share highlight" });
	await shareHighlight.getByRole("button", { name: "Share in buddy read" }).click();
	await expect(shareHighlight).toHaveCount(0);
	const share = cy.page.getByRole("dialog", { name: "Share to the buddy read" });
	await expect(share).toContainText("Paragraph 3 walks");
	await expect(styled).toHaveCount(0);
	await shootSheet(cy.page, share, "3-share-sheet");
	await share.getByRole("button", { name: "Cancel" }).click();
	await expect(share).toHaveCount(0);
	await cy.context.close();

	const dee = await openOnNewReader(browser, "dee");
	await expect(dee.page.locator(".reader-discussion-tick")).toHaveCount(1, { timeout: 15_000 });
	const marker = dee.page.locator(".reader-discussion-marker");
	await expect(marker).toHaveText("💬 1");
	await shoot(dee.page, "4-marker-390");
	const before = await readingPlace(dee.page);
	const box = await marker.boundingBox();
	if (!box) throw new Error("marker not laid out");
	await dee.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	const thread = dee.page.getByRole("dialog", { name: "Discussion" });
	await expect(thread).toContainText("The bridge again, at dusk.");
	await shootSheet(dee.page, thread, "5-thread");
	expect(await readingPlace(dee.page)).toEqual(before);
	await dee.page.keyboard.press("Escape");
	await expect(thread).toHaveCount(0);
	expect(await readingPlace(dee.page)).toEqual(before);

	// The saved position too: reopened, the book opens where it was.
	await dee.page.reload();
	await expect(dee.page.locator("[data-testid=reader-text][data-layout]")).toBeVisible({
		timeout: 20_000,
	});
	await expect.poll(() => readingPlace(dee.page)).toEqual(before);
	await dee.page.locator("[data-testid=reader-text]").click({ position: { x: 195, y: 400 } });
	await expect(dee.page.locator("[data-testid=reader-scrub-bar]")).not.toHaveClass(
		/reader-progress-bar--resting/,
	);
	await expect(dee.page.locator(".reader-discussion-ticks")).toHaveCSS("opacity", "1", {
		timeout: 15_000,
	});
	await expect(dee.page.locator(".reader-discussion-tick")).toBeVisible();
	await shoot(dee.page, "6-ticks-open-bar");
	await dee.context.close();

	const desktop = await openOnNewReader(browser, "dee", 1280);
	await expect(desktop.page.locator(".reader-discussion-marker")).toHaveText("💬 1");
	await shoot(desktop.page, "7-marker-1280");
	await desktop.context.close();
});
