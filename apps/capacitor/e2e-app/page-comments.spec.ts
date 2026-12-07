import { CLIENT_SYNC_CAPABILITIES } from "@lesefluss/core";
import {
	type APIRequestContext,
	type Browser,
	expect,
	type Page,
	request,
	test,
} from "@playwright/test";
import { smallComic } from "../e2e/helpers/page-book-fixtures";
import { authFile, BASE_URL, USERS, type UserKey } from "./support/app";
import { addToLibrary } from "./support/library";

/**
 * LESE-268.10: a comment pinned to a spot on a page of a page book, from the
 * header's Comment button, and the other member seeing it only once she reaches
 * its page.
 */
const COMIC = smallComic();
const COMMENT = "Look at the left panel.";
const SPOT = { x: 0.3, y: 0.4 };
const EDGE_SPOT = { x: 0.98, y: 0.01 };

async function expectPinsOnPage(page: Page, index: number) {
	const box = await drawnPage(page, index).boundingBox();
	if (!box) throw new Error(`page ${index} not laid out`);
	for (const pin of await page.locator("[data-page-pin]").all()) {
		const at = await pin.boundingBox();
		if (!at) throw new Error("pin not laid out");
		expect(at.x).toBeGreaterThanOrEqual(box.x - 1);
		expect(at.y).toBeGreaterThanOrEqual(box.y - 1);
		expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width + 1);
		expect(at.y + at.height).toBeLessThanOrEqual(box.y + box.height + 1);
	}
}

/** Sends what the app sends, so the server takes the caller for a 3.0 app that reads page books. */
function apiFor(user: UserKey): Promise<APIRequestContext> {
	return request.newContext({
		baseURL: BASE_URL,
		storageState: authFile(user),
		extraHTTPHeaders: { "X-Sync-Capabilities": CLIENT_SYNC_CAPABILITIES.join(",") },
	});
}

async function newPage(browser: Browser, user: UserKey, width: number) {
	const context = await browser.newContext({
		storageState: authFile(user),
		viewport: { width, height: width > 600 ? 800 : 844 },
	});
	return { context, page: await context.newPage() };
}

async function importComic(page: Page) {
	await page.goto("/app/tabs/library");
	await page.getByRole("button", { name: "Add book" }).click();
	const chooser = page.waitForEvent("filechooser");
	await page
		.getByRole("menuitem", { name: /^Import file/ })
		.or(page.getByRole("button", { name: /^Import file/ }))
		.click();
	await (await chooser).setFiles(COMIC.path);
	await addToLibrary(page, COMIC.title);
}

/** The comic's id on the server, once the app's push has put it there. */
async function syncedComicId(api: APIRequestContext): Promise<string> {
	let id: string | undefined;
	await expect
		.poll(
			async () => {
				const res = await api.get("/api/sync");
				const body = (await res.json()) as { books: { bookId: string; title: string }[] };
				id = body.books.find((b) => b.title === COMIC.title)?.bookId;
				return id ?? null;
			},
			{ timeout: 30_000 },
		)
		.not.toBeNull();
	return id as string;
}

async function openComic(page: Page) {
	await page.goto("/app/tabs/library");
	await page.locator(`[data-book-title="${COMIC.title}"]`).first().click();
	await page.waitForURL(/\/app\/tabs\/reader\//);
	// One page at a time: the default follows the text pagination setting, Scroll here.
	const bookId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
	const key = `lesefluss:page-layout:${bookId}`;
	if ((await page.evaluate((k) => localStorage.getItem(k), key)) !== "single") {
		await page.evaluate((k) => localStorage.setItem(k, "single"), key);
		await page.reload();
	}
	await expect(drawnPage(page, 1)).toBeVisible({ timeout: 30_000 });
}

const drawnPage = (page: Page, n: number) =>
	page.locator(
		`[data-testid="page-view-page"][data-status="drawn"][aria-label="Page ${n} of ${COMIC.pages}"]`,
	);

async function turnTo(page: Page, n: number) {
	for (let i = 0; i < 10 && !(await drawnPage(page, n).isVisible()); i++) {
		await page.keyboard.press("ArrowRight");
		await page.waitForTimeout(250);
	}
	await expect(drawnPage(page, n)).toBeVisible();
}

/** The header shows on a tap in the middle of the page when the reader hid it. */
async function commentButton(page: Page) {
	const button = page.getByTestId("page-comment-button");
	if (!(await button.isVisible())) {
		const box = await page.locator('[data-testid="page-view-page"]').first().boundingBox();
		if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	}
	await expect(button).toBeVisible();
	await expect(button).toBeEnabled();
	return button;
}

const shoot = (page: Page, name: string) =>
	page.screenshot({ path: test.info().outputPath(`${name}.png`) });

test("a comment on a spot of a page reaches the other member once she reaches that page", async ({
	browser,
}) => {
	test.setTimeout(240_000);
	const cy = await newPage(browser, "cy", 390);
	const dee = await newPage(browser, "dee", 390);
	await importComic(cy.page);
	await importComic(dee.page);
	const cyApi = await apiFor("cy");
	const deeApi = await apiFor("dee");
	const bookId = await syncedComicId(cyApi);
	const deeBookId = await syncedComicId(deeApi);
	// collection-read.spec.ts leaves cy and dee in a running read of this comic; a member gets one per book.
	// Only that one: the setup's read of LIVE_BOOK is reader-discussion.spec.ts's.
	for (const [api, comicId] of [
		[cyApi, bookId],
		[deeApi, deeBookId],
	] as const) {
		const running = (await (await api.get("/api/social/buddy-reads")).json()) as {
			id: string;
			myBookId: string;
		}[];
		for (const { id } of running.filter((r) => r.myBookId === comicId)) {
			await api.post("/api/social/buddy-read-leave", { data: { buddyReadId: id } });
		}
	}
	const { buddyReadId } = (await (
		await cyApi.post("/api/social/buddy-read", { data: { bookId, inviteeIds: [USERS.dee.id] } })
	).json()) as { buddyReadId: string };
	expect(buddyReadId).toBeTruthy();
	const inbox = (await (await deeApi.get("/api/social/inbox")).json()) as {
		items: { type: string; subject?: { buddyReadId?: string; inviteId?: string } }[];
	};
	const invite = inbox.items.find(
		(i) => i.type === "buddy_read_invite" && i.subject?.buddyReadId === buddyReadId,
	);
	const accepted = await deeApi.post("/api/social/buddy-read-invite-respond", {
		data: { inviteId: invite?.subject?.inviteId, action: "accept" },
	});
	expect(accepted.ok(), await accepted.text()).toBe(true);

	await openComic(cy.page);
	await turnTo(cy.page, 3);
	const button = await commentButton(cy.page);
	await shoot(cy.page, "1-header-button-390");
	await button.click();
	await expect(button).toHaveAttribute("aria-pressed", "true");
	await expect(cy.page.getByTestId("page-comment-placing")).toBeVisible();
	// Escape leaves the mode without a comment and without turning the page.
	await cy.page.keyboard.press("Escape");
	await expect(cy.page.getByTestId("page-comment-placing")).toHaveCount(0);
	await expect(drawnPage(cy.page, 3)).toBeVisible();
	await button.click();
	await shoot(cy.page, "2-placing-390");
	const box = await drawnPage(cy.page, 3).boundingBox();
	if (!box) throw new Error("page 3 not laid out");
	await cy.page.mouse.click(box.x + box.width * SPOT.x, box.y + box.height * SPOT.y);
	const composer = cy.page.getByRole("dialog", { name: "Comment on page 3" });
	await expect(composer).toBeVisible();
	await expect(drawnPage(cy.page, 3)).toBeAttached();
	const draft = cy.page.locator("[data-page-pin-draft]");
	await expect(draft).toHaveCount(1);
	await shoot(cy.page, "2b-draft-marker-390");
	await composer.getByPlaceholder("Your comment").fill(COMMENT);
	await composer.getByRole("button", { name: "Post" }).click();
	await expect(cy.page.getByText("Comment posted.")).toBeVisible();
	await expect(composer).toHaveCount(0);
	await expect(draft).toHaveCount(0);
	await expect(button).toBeFocused();
	const pin = cy.page.locator("[data-page-pin]");
	await expect(pin).toHaveCount(1, { timeout: 15_000 });
	const at = await pin.boundingBox();
	const page3 = await drawnPage(cy.page, 3).boundingBox();
	if (!at || !page3) throw new Error("pin not laid out");
	// The pin's tail, its top left corner on the page's upper half, is on the tapped spot.
	expect(Math.abs(at.x - (page3.x + page3.width * SPOT.x))).toBeLessThan(3);
	expect(Math.abs(at.y - (page3.y + page3.height * SPOT.y))).toBeLessThan(3);
	await shoot(cy.page, "3-pin-390");
	await cy.context.close();

	await openComic(dee.page);
	await expect(dee.page.getByTestId("page-comment-gate")).toContainText(
		"1 comment on later pages",
		{
			timeout: 15_000,
		},
	);
	await expect(dee.page.getByTestId("page-comment-gate")).toContainText(/Cy is on page \d/);
	await expect(dee.page.locator("[data-page-pin]")).toHaveCount(0);
	await shoot(dee.page, "4-gate-390");
	await turnTo(dee.page, 2);
	await dee.page.waitForTimeout(2_000);
	await expect(dee.page.locator("[data-page-pin]")).toHaveCount(0);
	expect(await dee.page.content()).not.toContain(COMMENT);
	await turnTo(dee.page, 3);
	await expect(dee.page.locator("[data-page-pin]")).toHaveCount(1, { timeout: 20_000 });
	await expect(dee.page.getByTestId("page-comment-gate")).toHaveCount(0);
	await shoot(dee.page, "5-pin-reached-390");
	const deePin = await dee.page.locator("[data-page-pin]").boundingBox();
	if (!deePin) throw new Error("pin not laid out");
	await dee.page.mouse.click(deePin.x + deePin.width / 2, deePin.y + deePin.height / 2);
	const thread = dee.page.getByRole("dialog", { name: "Discussion" });
	await expect(thread).toContainText(COMMENT);
	await expect(drawnPage(dee.page, 3)).toBeAttached();
	await shoot(dee.page, "6-thread-390");
	await dee.page.keyboard.press("Escape");
	await expect(thread).toHaveCount(0);

	const corner = await drawnPage(dee.page, 3).boundingBox();
	if (!corner) throw new Error("page 3 not laid out");
	await (await commentButton(dee.page)).click();
	await dee.page.mouse.click(
		corner.x + corner.width * EDGE_SPOT.x,
		corner.y + corner.height * EDGE_SPOT.y,
	);
	const edgeComposer = dee.page.getByRole("dialog", { name: "Comment on page 3" });
	await edgeComposer.getByPlaceholder("Your comment").fill("In the corner");
	await edgeComposer.getByRole("button", { name: "Post" }).click();
	await expect(dee.page.locator("[data-page-pin]")).toHaveCount(2, { timeout: 15_000 });
	await expectPinsOnPage(dee.page, 3);
	await shoot(dee.page, "7-edge-pin-390");

	await dee.page.setViewportSize({ width: 1280, height: 800 });
	await expect(dee.page.locator("[data-page-pin]")).toHaveCount(2);
	await commentButton(dee.page);
	await expectPinsOnPage(dee.page, 3);
	await shoot(dee.page, "8-pin-1280");
	await dee.context.close();
	await cyApi.dispose();
	await deeApi.dispose();
});
