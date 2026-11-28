import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";
import { apiAs, authFile, postJson, type UserKey } from "./support/app";
import { openBook } from "./support/library";

/**
 * A reading position crossing devices through the real server, on the new reader (§17 N10,
 * N10h): what the dev suite fakes with its remote-position hook, here end to end.
 */

const PARAGRAPHS = 400;
const ADOPTED = "Moved to where you left off on another device";
const SAVE_FAILED = "Couldn't save your reading progress";

const paragraphs = Array.from(
	{ length: PARAGRAPHS },
	(_, i) =>
		`Paragraph ${i + 1} walks along the river while the evening light settles on the water and the town grows quiet behind the old stone bridge.`,
);
const WORDS_PER_PARAGRAPH = paragraphs[0].split(/\s+/).length;
/** A position push waits SYNC_PUSH_DELAY_MS (5 s); a write-back would reach the server within this. */
const PUSH_WINDOW_MS = 7500;

type Row = { bookId: string; wordPosition: number; updatedAt: number };

/** A book no earlier run (a retry, --repeat-each) has read in. */
function freshBook(name: string) {
	const tag = Math.floor(Math.random() * 0x100000)
		.toString(16)
		.padStart(5, "0");
	return { bookId: `e2e${tag}`, title: `${name} ${tag}` };
}

const CONTENT = paragraphs.join("\n\n");
const SEEDED_AT = Date.now() - 60_000;

/** Pushes the book as a device does; the first push carries the text. */
async function pushBook(
	api: APIRequestContext,
	book: { bookId: string; title: string },
	position: { wordPosition: number; updatedAt: number; content?: string },
) {
	await postJson(api, "/api/sync", {
		books: [
			{
				...book,
				author: "E2E",
				fileSize: CONTENT.length,
				wordCount: PARAGRAPHS * WORDS_PER_PARAGRAPH,
				metadataUpdatedAt: SEEDED_AT,
				...position,
			},
		],
		settings: null,
		highlights: [],
	});
}

const seedBook = (api: APIRequestContext, bookId: string, title: string) =>
	pushBook(api, { bookId, title }, { wordPosition: 0, updatedAt: SEEDED_AT, content: CONTENT });

async function serverRow(api: APIRequestContext, bookId: string): Promise<Row> {
	const { books } = await postJson<{ books: Row[] }>(api, "/api/sync/pull", { have: [bookId] });
	const row = books.find((b) => b.bookId === bookId);
	if (!row) throw new Error(`No server row for ${bookId}`);
	return row;
}

/** The row after the push window: what a late write-back would have left there. */
async function serverRowAfterPushWindow(page: Page, api: APIRequestContext, bookId: string) {
	await page.waitForTimeout(PUSH_WINDOW_MS);
	return serverRow(api, bookId);
}

/** Waits for the server row to leave `from` (a device's debounced push), sparing the account's sync budget. */
async function nextServerPosition(api: APIRequestContext, bookId: string, from: number) {
	let row: Row | undefined;
	await expect
		.poll(
			async () => {
				// A 429 from the account's shared sync budget is a poll to try again, not a failure.
				row = await serverRow(api, bookId).catch(() => row);
				return row?.wordPosition ?? from;
			},
			{ timeout: 20_000, intervals: [2000] },
		)
		.not.toBe(from);
	return row as Row;
}

/** Runs before the app's code: this device's clock reads `skewMs` ahead; timers are untouched. */
function skewClock(skewMs: number) {
	const RealDate = Date;
	const now = () => RealDate.now() + skewMs;
	class SkewedDate extends RealDate {
		constructor(...args: ConstructorParameters<typeof Date> | []) {
			if (args.length === 0) super(now());
			else super(...(args as ConstructorParameters<typeof Date>));
		}
		static now() {
			return now();
		}
	}
	globalThis.Date = SkewedDate as DateConstructor;
}

async function openDevice(browser: Browser, user: UserKey, title: string, skewMs = 0) {
	const context = await browser.newContext({
		storageState: authFile(user),
		viewport: { width: 390, height: 844 },
	});
	if (skewMs) await context.addInitScript(skewClock, skewMs);
	const page = await context.newPage();
	await page.goto("/app/tabs/library");
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});
	await expect(page.locator(`[data-book-title="${title}"]`)).toHaveCount(1, { timeout: 20_000 });
	await openBook(page, title);
	await expect(page.locator("[data-testid=labs-reader-text][data-layout]")).toBeVisible({
		timeout: 20_000,
	});
	// The open's own settle, so the test reads the position the book opened at.
	await page.waitForTimeout(1500);
	return { context, page };
}

function paragraphsInView(page: Page) {
	return page.evaluate(() => {
		const host = document.querySelector("[data-testid=labs-reader-text]");
		if (!host) return [];
		const seen = new Set<number>();
		const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const text = node.textContent ?? "";
			const re = /Paragraph (\d+) /g;
			for (let m = re.exec(text); m; m = re.exec(text)) {
				const range = document.createRange();
				range.setStart(node, m.index);
				range.setEnd(node, m.index + m[0].length);
				const rect = range.getClientRects()[0];
				if (
					rect &&
					rect.bottom > 0 &&
					rect.top < innerHeight &&
					rect.right > 0 &&
					rect.left < innerWidth
				)
					seen.add(Number(m[1]));
			}
		}
		return [...seen].sort((a, b) => a - b);
	});
}

const paragraphOf = (word: number) => Math.floor(word / WORDS_PER_PARAGRAPH) + 1;

/** The paragraph holding `word` opens the screen (the reader keeps the saved word's line on top). */
async function expectAtTop(page: Page, word: number) {
	const target = paragraphOf(word);
	await expect
		.poll(async () => Math.abs(((await paragraphsInView(page))[0] ?? 0) - target), {
			timeout: 10_000,
			message: `paragraph ${target} at the top`,
		})
		.toBeLessThanOrEqual(1);
}

/** Reads on: a few wheel turns over the text, then the rest the reader saves on. */
async function readOn(page: Page) {
	const box = await page.locator("[data-testid=labs-reader-text]").boundingBox();
	if (!box) throw new Error("No reader text");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	for (let i = 0; i < 4; i++) {
		await page.mouse.wheel(0, 700);
		await page.waitForTimeout(250);
	}
	// Past the scroll end, where the reader saves.
	await page.waitForTimeout(1500);
}

/** The web app's foreground pull: what returning to the tab does. */
async function returnToTab(page: Page) {
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
}

test.describe("reading position across devices", () => {
	test.describe.configure({ timeout: 120_000 });

	test("N10: a second device saves a further position through the real server while the book lies open and idle on the first; the first moves there with its toast, and its next save neither fails nor moves back", async ({
		browser,
	}) => {
		const { bookId, title } = freshBook("The Two Devices Test");
		const api = await apiAs("ivy");
		await seedBook(api, bookId, title);

		const first = await openDevice(browser, "ivy", title);
		expect(await paragraphsInView(first.page)).toContain(1);

		const second = await openDevice(browser, "ivy", title);
		await readOn(second.page);
		const theirs = await nextServerPosition(api, bookId, 0);
		expect(theirs.wordPosition, "the second device read on").toBeGreaterThan(
			WORDS_PER_PARAGRAPH * 10,
		);
		await second.context.close();

		await returnToTab(first.page);
		await expect(first.page.getByText(ADOPTED)).toBeVisible({ timeout: 15_000 });
		await expectAtTop(first.page, theirs.wordPosition);
		expect(
			(await serverRowAfterPushWindow(first.page, api, bookId)).wordPosition,
			"the adopt writes the old word nothing back",
		).toBe(theirs.wordPosition);

		await readOn(first.page);
		const mine = await nextServerPosition(api, bookId, theirs.wordPosition);
		expect(mine.wordPosition, "the next save goes on from there").toBeGreaterThan(
			theirs.wordPosition,
		);
		expect(mine.updatedAt).toBeGreaterThan(theirs.updatedAt);
		await expect(first.page.getByText(SAVE_FAILED)).toHaveCount(0);
		await expectAtTop(first.page, mine.wordPosition);

		await first.page.reload();
		await expect(first.page.locator("[data-testid=labs-reader-text][data-layout]")).toBeVisible({
			timeout: 20_000,
		});
		await expectAtTop(first.page, mine.wordPosition);
		await first.context.close();
		await api.dispose();
	});

	test("N10h: a device whose clock runs 2 minutes ahead saves a position; the device and the server keep it, nothing rewinds, and a later save from a device with a correct clock still lands", async ({
		browser,
	}) => {
		const { bookId, title } = freshBook("The Fast Clock Test");
		const api = await apiAs("jay");
		await seedBook(api, bookId, title);

		// A save made before the device's first pull measured its clock: stamped 2 minutes ahead.
		const unmeasured = PARAGRAPHS * WORDS_PER_PARAGRAPH * 0.1;
		await pushBook(
			api,
			{ bookId, title },
			{ wordPosition: unmeasured, updatedAt: Date.now() + 120_000 },
		);
		const clamped = await serverRow(api, bookId);
		expect(clamped.wordPosition, "the server keeps the fast save").toBe(unmeasured);
		expect(clamped.updatedAt, "at a revision no later than its own clock").toBeLessThanOrEqual(
			Date.now() + 1_000,
		);

		const fast = await openDevice(browser, "jay", title, 120_000);
		await expectAtTop(fast.page, unmeasured);
		expect((await fast.page.evaluate(() => Date.now())) - Date.now()).toBeGreaterThan(110_000);
		await readOn(fast.page);
		const ahead = await nextServerPosition(api, bookId, unmeasured);
		expect(ahead.wordPosition, "the fast device read on").toBeGreaterThan(
			unmeasured + WORDS_PER_PARAGRAPH * 10,
		);
		expect(ahead.updatedAt, "the server stamps no revision from the future").toBeLessThanOrEqual(
			Date.now() + 5_000,
		);

		// Offline for the reopen, so the word on screen is the one this device kept, not the server's copy.
		await fast.page.route("**/api/sync**", (route) => route.abort());
		await fast.page.reload();
		await expect(fast.page.locator("[data-testid=labs-reader-text][data-layout]")).toBeVisible({
			timeout: 20_000,
		});
		await expectAtTop(fast.page, ahead.wordPosition);
		await fast.page.unrouteAll();
		expect(
			(await serverRowAfterPushWindow(fast.page, api, bookId)).wordPosition,
			"nothing rewound on the server",
		).toBe(ahead.wordPosition);

		const honest = await openDevice(browser, "jay", title);
		await expectAtTop(honest.page, ahead.wordPosition);
		await readOn(honest.page);
		const later = await nextServerPosition(api, bookId, ahead.wordPosition);
		expect(later.wordPosition, "the honest device's later save lands").toBeGreaterThan(
			ahead.wordPosition,
		);
		await expect(honest.page.getByText(SAVE_FAILED)).toHaveCount(0);
		await honest.context.close();

		await returnToTab(fast.page);
		await expect(fast.page.getByText(ADOPTED)).toBeVisible({ timeout: 15_000 });
		await expectAtTop(fast.page, later.wordPosition);
		expect(
			(await serverRowAfterPushWindow(fast.page, api, bookId)).wordPosition,
			"the fast device writes nothing back",
		).toBe(later.wordPosition);
		await fast.context.close();
		await api.dispose();
	});
});
