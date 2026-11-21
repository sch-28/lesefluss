import { buildEpubBuffer } from "@lesefluss/book-import/test-fixtures/build-epub";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { pendingPositionKey } from "../../src/services/pending-position";
import { importEpubViaFilePicker, openBookFromLibrary, resetStorage } from "../helpers/seed";
import { reader } from "../page-objects/reader";
import { PHONE } from "./fixtures";
import { charStarts, installOracle, oracleTopWord } from "./oracle";

/**
 * The lifecycle lane of the position harness (LESE-103.8): the new reader in
 * the app shell (labs flag on) on the web build's SQLite in OPFS. Expected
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
	__lastScrollAt: number;
};

const dbRow = (page: Page, bookId: string) =>
	page.evaluate((id) => (window as unknown as LaneWindow).__lesefluss_e2e_readBookRow(id), bookId);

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

const readerText = (page: Page) => page.locator("[data-testid=labs-reader-text][data-layout]");

/** Opens the book from the library on the new reader, with the oracle on the stored text. */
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
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});
	return openReader(page);
}

/** Nothing scrolled for `quietMs` and two frames were drawn. */
async function rest(page: Page, quietMs = 700) {
	await page.evaluate(async (quiet) => {
		const w = window as unknown as LaneWindow;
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
	await expect(page.locator("[data-testid=labs-reader]")).toHaveCount(0);
}

/**
 * Reads to a word, leaves and comes back within the session's grace period:
 * the second mount is handed the book's cached row from before the read.
 * Returns what the lane checks: the read word, the stale seed and where the
 * reader and the database end up.
 */
async function remountWithStaleSeed(page: Page, isSeedHandlingBroken: boolean) {
	const bookId = await importBook(page);
	const read = await readOn(page, bookId);
	expect(read, "the read moved the position").toBeGreaterThan(0);
	const readRow = await dbRow(page, bookId);
	const before = (await seeds(page)).length;
	if (isSeedHandlingBroken)
		await page.evaluate(() => {
			(window as unknown as LaneWindow).__lesefluss_e2e_breakSeed = true;
		});
	await leave(page);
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

	test("M5: leaving while RSVP plays saves the word RSVP showed last", async ({ page }) => {
		test.setTimeout(120_000);
		const bookId = await importBook(page);
		const text = await storedText(page, bookId);
		const start = await readOn(page, bookId);
		await page.getByRole("button", { name: "RSVP", exact: true }).click();
		await expect(page.getByTestId("labs-rsvp")).toBeVisible();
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
		await page.getByTestId("labs-rsvp").getByRole("button", { name: "Play", exact: true }).click();
		await page.waitForTimeout(3500);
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
	});
});

async function openLibrary(context: BrowserContext) {
	const page = await context.newPage();
	await page.goto("/tabs/library");
	await expect(page.locator(`[data-book-title="${TITLE}"]`).first()).toBeVisible();
	await page.waitForFunction(() => !!(window as unknown as LaneWindow).__lesefluss_e2e_db);
	return page;
}
