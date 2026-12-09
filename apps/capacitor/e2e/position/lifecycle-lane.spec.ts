import { buildEpubBuffer } from "@lesefluss/book-import/test-fixtures/build-epub";
import { type BrowserContext, expect, type Page } from "@playwright/test";
import { BROWSE_STRIP_PX } from "../../src/reader/shell/browse-strip-inset";
import { pendingPositionKey } from "../../src/services/pending-position";
// Its pages are not framed: the import brings the guard that refuses a retry without a frame stall.
import { test } from "../helpers/framed-page";
import { importEpubViaFilePicker, openBookFromLibrary, resetStorage } from "../helpers/seed";
import { reader } from "../page-objects/reader";
import { PHONE } from "./fixtures";
import { charStarts, installOracle, oracleTopWord } from "./oracle";

/**
 * The lifecycle lane of the position harness (LESE-103.8): the reader in
 * the app shell on the web build's SQLite in OPFS. Expected
 * words come from the oracle over the book's stored text, read back from the
 * database, never from the reader.
 */
test.use({ viewport: PHONE });

const TITLE = "Lifecycle Book";
const CHAPTERS = 6;
const PARAGRAPHS = 12;
const PARAGRAPH_WORDS = 40;

/** Every word is a unique label, so a word RSVP shows names its own index. */
function lifecycleEpub() {
	let label = 0;
	const paragraph = () =>
		`<p>${Array.from({ length: PARAGRAPH_WORDS }, () => `q${label++}`).join(" ")}</p>`;
	return buildEpubBuffer({
		title: TITLE,
		chapters: Array.from({ length: CHAPTERS }, (_, c) => ({
			id: `c${c}`,
			href: `c${c}.xhtml`,
			title: `Part ${c + 1}`,
			body: Array.from({ length: PARAGRAPHS }, paragraph).join("\n"),
		})),
	});
}

type Row = { wordPosition: number; updatedAt: number; lastRead: number | null };
type Seed = { bookId: string; wordPosition: number; updatedAt: number };
type LaneWindow = Window & {
	__lesefluss_e2e_readBookRow(id: string): Promise<Row | null>;
	__lesefluss_e2e_db: {
		kind(): string | null;
		query(sql: string): Promise<Record<string, unknown>[]>;
		execute(sql: string): Promise<void>;
	};
	__lesefluss_e2e_seeds?: Seed[];
	__lesefluss_e2e_breakSeed?: boolean;
	__lesefluss_e2e_staleSeed?: Seed;
	__lesefluss_e2e_saveRequests?: number;
	__lesefluss_e2e_syncPushRequests?: number;
	__lastScrollAt: number;
};

const dbRow = (page: Page, bookId: string) =>
	page.evaluate((id) => (window as unknown as LaneWindow).__lesefluss_e2e_readBookRow(id), bookId);

/** Position writes this page asked for, counted before the database sees them. */
const saveRequests = (page: Page) =>
	page.evaluate(() => (window as unknown as LaneWindow).__lesefluss_e2e_saveRequests ?? 0);

const syncPushRequests = (page: Page) =>
	page.evaluate(() => (window as unknown as LaneWindow).__lesefluss_e2e_syncPushRequests ?? 0);

const seeds = (page: Page) =>
	page.evaluate(() => (window as unknown as LaneWindow).__lesefluss_e2e_seeds?.slice() ?? []);

const pending = (page: Page, bookId: string) =>
	page.evaluate((key) => {
		const raw = localStorage.getItem(key);
		return raw
			? (JSON.parse(raw) as { word: number; at: number; rev: number; stamp?: number })
			: null;
	}, pendingPositionKey(bookId));

/** The book's canonical text as the database holds it. */
async function storedText(page: Page, bookId: string) {
	const rows = await page.evaluate(
		(id) =>
			(window as unknown as LaneWindow).__lesefluss_e2e_db.query(
				`SELECT content FROM book_content WHERE book_id = '${id}'`,
			),
		bookId,
	);
	const text = rows[0]?.content;
	if (typeof text !== "string") throw new Error("the book has no stored text");
	return text;
}

/** The reference tokenizer's index of the word that reads `label`. */
function wordOfLabel(text: string, label: string) {
	const starts = charStarts(text);
	const index = starts.findIndex((start) =>
		new RegExp(`^${label}(\\s|$)`).test(text.slice(start, start + label.length + 1)),
	);
	if (index < 0) throw new Error(`no word reads ${label}`);
	return index;
}

const readerText = (page: Page) => page.locator("[data-testid=reader-text][data-layout]");

/** Opens the book from the library, with the oracle on the stored text. */
async function openReader(page: Page) {
	await openBookFromLibrary(page, TITLE);
	await expect(readerText(page)).toHaveAttribute("data-layout", "scroll");
	const bookId = reader.bookIdFromUrl(page);
	await installOracle(page, await storedText(page, bookId));
	await page.evaluate(() => {
		const w = window as unknown as LaneWindow;
		w.__lastScrollAt = performance.now();
		document.addEventListener(
			"scroll",
			() => {
				w.__lastScrollAt = performance.now();
			},
			{ capture: true, passive: true },
		);
	});
	await rest(page);
	return bookId;
}

async function importBook(page: Page) {
	await resetStorage(page);
	await importEpubViaFilePicker(page, {
		buffer: await lifecycleEpub(),
		fileName: "lifecycle.epub",
		title: TITLE,
	});
	return openReader(page);
}

/** Nothing scrolled for `quietMs` and two frames were drawn; the wheel Playwright sent lands first. */
async function rest(page: Page, quietMs = 700) {
	await page.evaluate(async (quiet) => {
		const w = window as unknown as LaneWindow;
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		while (performance.now() - w.__lastScrollAt < quiet)
			await new Promise((r) => setTimeout(r, 50));
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
	}, quietMs);
}

/** Wheels on and waits until the database holds the word the oracle reads at rest. */
async function readOn(page: Page, bookId: string, deltaY = 700) {
	const box = await readerText(page).boundingBox();
	if (!box) throw new Error("no reader text");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.wheel(0, deltaY);
	await rest(page);
	const word = await oracleTopWord(page);
	await expect.poll(async () => (await dbRow(page, bookId))?.wordPosition).toBe(word);
	return word;
}

/** Back to the library: the reader unmounts and its leave flushes. */
async function leave(page: Page) {
	await page.goBack();
	await expect(page.locator("[data-testid=reader-shell]")).toHaveCount(0);
}

/**
 * Reads to a word, leaves and comes back within the session's grace period:
 * the second mount is handed the book's cached row from before the read.
 * Returns what the lane checks: the read word, the stale seed and where the
 * reader and the database end up.
 */
async function remountWithStaleSeed(page: Page, isSeedHandlingBroken: boolean) {
	const bookId = await importBook(page);
	const unread = await dbRow(page, bookId);
	const read = await readOn(page, bookId);
	expect(read, "the read moved the position").toBeGreaterThan(0);
	const readRow = await dbRow(page, bookId);
	const before = (await seeds(page)).length;
	if (isSeedHandlingBroken)
		await page.evaluate(() => {
			(window as unknown as LaneWindow).__lesefluss_e2e_breakSeed = true;
		});
	await leave(page);
	// The cached row from before the read, as a re-mount mid-navigation was handed it before LESE-408.
	await page.evaluate(
		(seed) => {
			(window as unknown as LaneWindow).__lesefluss_e2e_staleSeed = seed;
		},
		{ bookId, wordPosition: unread?.wordPosition ?? 0, updatedAt: unread?.updatedAt ?? 0 },
	);
	await openReader(page);
	await page.waitForTimeout(1500);
	await rest(page);
	const remounted = (await seeds(page)).slice(before).filter((s) => s.bookId === bookId);
	const stale = remounted.find((s) => s.wordPosition !== read);
	return {
		bookId,
		read,
		readRev: readRow?.updatedAt ?? 0,
		stale,
		onScreen: await oracleTopWord(page),
		saved: (await dbRow(page, bookId))?.wordPosition,
	};
}

test.describe("position harness, lifecycle lane", () => {
	test("L5, L5b, L14: a remount within the grace period is handed a stale row and keeps the read word; leaving again saves only newer words", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const run = await remountWithStaleSeed(page, false);
		expect(run.stale, "the second mount was handed a row from before the read").toBeDefined();
		expect(run.stale?.updatedAt ?? 0, "that row is older than the saved one").toBeLessThan(
			run.readRev,
		);
		expect(run.onScreen, "the reader shows the read word, not the stale seed").toBe(run.read);
		expect(run.saved, "the database keeps the read word").toBe(run.read);

		// The first mount's leave flushed before this read: it must not land over it.
		const newer = await readOn(page, run.bookId, 900);
		expect(newer).toBeGreaterThan(run.read);
		await page.waitForTimeout(2500);
		expect((await dbRow(page, run.bookId))?.wordPosition, "no older flush lands after").toBe(newer);
		await leave(page);
		// Past the grace period the session is disposed, and its last flush with it.
		await page.waitForTimeout(3000);
		expect((await dbRow(page, run.bookId))?.wordPosition, "disposal keeps the newest word").toBe(
			newer,
		);
	});

	test("the same remount with seed handling broken on purpose turns the lane red", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const run = await remountWithStaleSeed(page, true);
		expect(run.stale, "the second mount was handed a row from before the read").toBeDefined();
		expect(run.saved, "the broken seed overwrote the saved word").toBe(run.stale?.wordPosition);
		expect(run.saved).not.toBe(run.read);
	});

	test("L2n: reopened in a fresh page without input, the word comes back through the database in OPFS", async ({
		page,
		context,
	}) => {
		test.setTimeout(120_000);
		const bookId = await importBook(page);
		const read = await readOn(page, bookId);
		await leave(page);
		await expect.poll(() => pending(page, bookId)).toBeNull();
		await page.close();

		const fresh = await openLibrary(context);
		expect(
			await fresh.evaluate(() => (window as unknown as LaneWindow).__lesefluss_e2e_db.kind()),
			"the web build's database is SQLite on OPFS",
		).toBe("opfs");
		expect(await pending(fresh, bookId), "no fallback entry can hand the word over").toBeNull();
		expect((await dbRow(fresh, bookId))?.wordPosition).toBe(read);
		// A word only the database knows, the first of a paragraph so it starts the top line.
		const elsewhere = wordOfLabel(await storedText(fresh, bookId), `q${PARAGRAPH_WORDS * 30}`);
		expect(elsewhere).not.toBe(read);
		const row = await dbRow(fresh, bookId);
		await fresh.evaluate(
			([id, word, rev]) =>
				(window as unknown as LaneWindow).__lesefluss_e2e_db.execute(
					`UPDATE books SET word_position = ${word}, updated_at = ${rev} WHERE id = '${id}'`,
				),
			[bookId, elsewhere, (row?.updatedAt ?? 0) + 1] as const,
		);
		// The app's cache still holds the row as the library loaded it; a new load reads the file.
		await fresh.reload();
		await expect(fresh.locator(`[data-book-title="${TITLE}"]`).first()).toBeVisible();
		await openReader(fresh);
		expect(await oracleTopWord(fresh), "the reader opens at the database's word").toBe(elsewhere);
		await fresh.waitForTimeout(1500);
		expect((await dbRow(fresh, bookId))?.wordPosition, "opening saves nothing over it").toBe(
			elsewhere,
		);
		expect(await saveRequests(fresh), "nor asks for any write").toBe(0);
		expect((await dbRow(fresh, bookId))?.updatedAt, "the row keeps its revision").toBe(
			(row?.updatedAt ?? 0) + 1,
		);
	});

	test("L11: a tab killed mid-read with its save not committed reopens at the pending word with its revision", async ({
		page,
		context,
	}) => {
		test.setTimeout(120_000);
		const bookId = await importBook(page);
		const committed = await readOn(page, bookId);
		// Every later position write fails and never commits, as one cut off by the kill would.
		await page.evaluate(() =>
			(window as unknown as LaneWindow).__lesefluss_e2e_db.execute(
				"CREATE TRIGGER lane_hold BEFORE UPDATE OF word_position ON books BEGIN SELECT RAISE(ABORT, 'held'); END",
			),
		);
		const box = await readerText(page).boundingBox();
		await page.mouse.move((box?.x ?? 0) + 100, (box?.y ?? 0) + 200);
		await page.mouse.wheel(0, 800);
		await rest(page);
		const unsaved = await oracleTopWord(page);
		expect(unsaved).toBeGreaterThan(committed);
		await expect.poll(async () => (await pending(page, bookId))?.word).toBe(unsaved);
		const entry = await pending(page, bookId);
		expect(entry?.stamp, "the entry carries its position revision").toBeDefined();

		const cdp = await context.newCDPSession(page);
		const crashed = page.waitForEvent("crash");
		void cdp.send("Page.crash").catch(() => {});
		await crashed;
		await page.close().catch(() => {});

		const fresh = await openLibrary(context);
		expect((await dbRow(fresh, bookId))?.wordPosition, "the killed write never landed").toBe(
			committed,
		);
		await fresh.evaluate(() =>
			(window as unknown as LaneWindow).__lesefluss_e2e_db.execute("DROP TRIGGER lane_hold"),
		);
		await openReader(fresh);
		expect(await oracleTopWord(fresh), "the reader reopens at the pending word").toBe(unsaved);
		await expect.poll(async () => (await dbRow(fresh, bookId))?.wordPosition).toBe(unsaved);
		expect((await dbRow(fresh, bookId))?.updatedAt, "saved with the entry's own revision").toBe(
			entry?.stamp,
		);
		expect(await pending(fresh, bookId), "the entry was consumed").toBeNull();
	});

	test("L7, L8, L10: leaving ×3 without moving, leaving during the opening's landing and hiding ×5 write nothing", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const bookId = await importBook(page);
		const read = await readOn(page, bookId);
		await page.waitForTimeout(1000);
		const row = await dbRow(page, bookId);
		const requests = await saveRequests(page);

		for (let i = 0; i < 3; i++) {
			await leave(page);
			await openReader(page);
			expect(await oracleTopWord(page), `reopen ${i + 1}`).toBe(read);
			await page.waitForTimeout(500);
		}
		await leave(page);
		expect(await saveRequests(page), "L7: leaving without moving writes nothing").toBe(requests);

		await openBookFromLibrary(page, TITLE);
		await expect(readerText(page)).toHaveAttribute("data-layout", "scroll");
		await leave(page);
		await page.waitForTimeout(1000);
		expect(await saveRequests(page), "L8: leaving during the landing writes nothing").toBe(
			requests,
		);

		await openReader(page);
		for (let i = 0; i < 5; i++) {
			await page.evaluate(async (state) => {
				for (const s of [state, "visible"]) {
					Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
					Object.defineProperty(document, "hidden", {
						configurable: true,
						get: () => s === "hidden",
					});
					document.dispatchEvent(new Event("visibilitychange"));
					await new Promise((r) => setTimeout(r, 100));
				}
			}, "hidden");
		}
		await page.waitForTimeout(1000);
		expect(await saveRequests(page), "L10: hiding without moving writes nothing").toBe(requests);
		expect(await dbRow(page, bookId), "the row is untouched").toEqual(row);
		expect(row?.wordPosition).toBe(read);
	});

	test("L10b: a page frozen right after a read and then killed reopens at the read word", async ({
		page,
		context,
	}) => {
		test.setTimeout(120_000);
		const bookId = await importBook(page);
		const box = await readerText(page).boundingBox();
		await page.mouse.move((box?.x ?? 0) + 100, (box?.y ?? 0) + 200);
		await page.mouse.wheel(0, 800);
		await rest(page);
		const read = await oracleTopWord(page);
		expect(read).toBeGreaterThan(0);
		const cdp = await context.newCDPSession(page);
		await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
		const crashed = page.waitForEvent("crash");
		void cdp.send("Page.crash").catch(() => {});
		await crashed;
		await page.close().catch(() => {});

		const fresh = await openLibrary(context);
		await openReader(fresh);
		expect(await oracleTopWord(fresh), "the reader reopens at the read word").toBe(read);
		await expect.poll(async () => (await dbRow(fresh, bookId))?.wordPosition).toBe(read);
	});

	test("I10: a scrub drag released on the bar shows the start of the paragraph it points into and writes nothing", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const bookId = await importBook(page);
		const text = await storedText(page, bookId);
		const starts = charStarts(text);
		const paragraphStarts = starts
			.map((_, i) => i)
			.filter((i) => i === 0 || text.slice(starts[i - 1], starts[i]).includes("\n"));
		await page.waitForTimeout(500);
		await reader.showProgressBar(page);
		const row = await dbRow(page, bookId);
		const requests = await saveRequests(page);

		const bar = page.getByTestId("reader-scrub-bar");
		const box = await bar.boundingBox();
		if (!box) throw new Error("no scrub bar");
		const y = box.y + box.height / 2;
		const release = box.x + box.width * 0.6;
		await page.mouse.move(box.x + box.width * 0.2, y);
		await page.mouse.down();
		await page.mouse.move(release, y, { steps: 10 });
		await page.mouse.up();
		await rest(page);
		await page.waitForTimeout(500);
		await rest(page);

		const target = Math.min(
			starts.length - 1,
			Math.round(((release - box.x) / box.width) * starts.length),
		);
		const paragraph = paragraphStarts.filter((i) => i <= target).at(-1);
		expect(paragraph, "the target is mid-paragraph, so the snap is seen").toBeLessThan(target);
		// A scrub browses: the view lands below the browse strip (LESE-338 made it 48 px).
		expect(await oracleTopWord(page, BROWSE_STRIP_PX), "the view shows the paragraph's start").toBe(
			paragraph,
		);
		await page.waitForTimeout(1000);
		expect(await saveRequests(page), "a scrub is a preview: nothing is written").toBe(requests);
		expect(await dbRow(page, bookId)).toEqual(row);
	});

	test("M5: leaving while RSVP plays saves the word RSVP showed last", async ({ page }) => {
		test.setTimeout(120_000);
		const bookId = await importBook(page);
		const text = await storedText(page, bookId);
		const start = await readOn(page, bookId);
		await page.getByRole("button", { name: "Switch to RSVP reader" }).click();
		await expect(page.getByTestId("reader-rsvp")).toBeVisible();
		await page.evaluate(() => {
			const w = window as unknown as { __rsvpShown: string | null };
			w.__rsvpShown = null;
			const read = () => {
				const parts = [".rsvp-before", ".rsvp-focal", ".rsvp-after"].map(
					(s) => document.querySelector(s)?.textContent ?? "",
				);
				const word = parts.join("").trim();
				if (word) w.__rsvpShown = word;
			};
			new MutationObserver(read).observe(document.body, {
				subtree: true,
				childList: true,
				characterData: true,
			});
		});
		await page
			.getByTestId("reader-rsvp")
			.getByRole("button", { name: "Play", exact: true })
			.click();
		await page.waitForTimeout(3500);
		const pushes = await syncPushRequests(page);
		await leave(page);
		const shown = await page.evaluate(
			() => (window as unknown as { __rsvpShown: string | null }).__rsvpShown,
		);
		expect(shown, "RSVP showed words").toMatch(/^q\d+$/);
		const expected = wordOfLabel(text, shown as string);
		expect(expected, "RSVP played on from the read word").toBeGreaterThan(start);
		await expect.poll(async () => (await dbRow(page, bookId))?.wordPosition).toBe(expected);
		await page.waitForTimeout(2500);
		expect((await dbRow(page, bookId))?.wordPosition, "nothing older lands after").toBe(expected);
		expect(await syncPushRequests(page), "the leave asks for a sync push").toBeGreaterThan(pushes);
	});
});

async function openLibrary(context: BrowserContext) {
	const page = await context.newPage();
	await page.goto("/tabs/library");
	await expect(page.locator(`[data-book-title="${TITLE}"]`).first()).toBeVisible();
	await page.waitForFunction(() => !!(window as unknown as LaneWindow).__lesefluss_e2e_db);
	return page;
}
