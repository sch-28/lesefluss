import { buildEpubBuffer } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
import { BROWSE_STRIP_PX } from "../src/reader/shell/browse-strip-inset";
import { importEpubViaFilePicker, openBookFromLibrary, resetStorage } from "./helpers/seed";
import { reader } from "./page-objects/reader";
import { PHONE } from "./position/fixtures";
import { charStarts, installOracle, oracleTopWord } from "./position/oracle";

/**
 * The reader's everyday flows in the real app shell, checked
 * against the database row, where the position lanes drive the layout harness.
 */
test.use({ viewport: PHONE });

const TITLE = "Flows Book";
const CHAPTERS = 6;
const PARAGRAPHS = 12;
const PARAGRAPH_WORDS = 40;
const CHAPTER_WORDS = PARAGRAPHS * PARAGRAPH_WORDS;

const ADOPTED = "Moved to where you left off on another device";
const KEPT = "Newer position from another device";

/** Every word is a unique label, so the word on screen names its own place. */
function flowsEpub() {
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

type Row = { wordPosition: number; updatedAt: number };
type FlowsWindow = Window & {
	__lesefluss_e2e_readBookRow(id: string): Promise<Row | null>;
	__lesefluss_e2e_db: { query(sql: string): Promise<Record<string, unknown>[]> };
	__lesefluss_e2e_remotePosition?(id: string, word: number, rev: number): Promise<void>;
	__lesefluss_e2e_saveRequests?: number;
	__lastScrollAt: number;
};

const dbWord = async (page: Page, bookId: string) =>
	(
		await page.evaluate(
			(id) => (window as unknown as FlowsWindow).__lesefluss_e2e_readBookRow(id),
			bookId,
		)
	)?.wordPosition;

const saveRequests = (page: Page) =>
	page.evaluate(() => (window as unknown as FlowsWindow).__lesefluss_e2e_saveRequests ?? 0);

async function storedText(page: Page, bookId: string) {
	const rows = await page.evaluate(
		(id) =>
			(window as unknown as FlowsWindow).__lesefluss_e2e_db.query(
				`SELECT content FROM book_content WHERE book_id = '${id}'`,
			),
		bookId,
	);
	const text = rows[0]?.content;
	if (typeof text !== "string") throw new Error("the book has no stored text");
	return text;
}

function wordOfLabel(text: string, label: string) {
	const starts = charStarts(text);
	const index = starts.findIndex((start) =>
		new RegExp(`^${label}(\\s|$)`).test(text.slice(start, start + label.length + 1)),
	);
	if (index < 0) throw new Error(`no word reads ${label}`);
	return index;
}

const bookmarkWords = (page: Page, bookId: string) =>
	page.evaluate(async (bookId) => {
		const db = window.__lesefluss_e2e_db;
		if (!db) throw new Error("No __lesefluss_e2e_db hook");
		const rows = await db.query(
			`SELECT word FROM bookmarks WHERE book_id = '${bookId}' AND deleted = 0 ORDER BY word`,
		);
		return rows.map((row) => Number(row.word));
	}, bookId);

function labelOfWord(text: string, word: number) {
	const start = charStarts(text)[word];
	return text.slice(start).split(/\s/, 1)[0];
}

/** Whether the word reading `label` is painted inside the window. */
const isOnScreen = (page: Page, label: string) =>
	page.evaluate((label) => {
		const host = document.querySelector("[data-testid=reader-text]");
		const walker = document.createTreeWalker(host as Node, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const at = node.textContent?.search(new RegExp(`\\b${label}\\b`)) ?? -1;
			if (at < 0) continue;
			const range = document.createRange();
			range.setStart(node, at);
			range.setEnd(node, at + label.length);
			const r = range.getBoundingClientRect();
			return (
				r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
			);
		}
		return false;
	}, label);

const readerText = (page: Page) => page.locator("[data-testid=reader-text][data-layout]");

async function rest(page: Page, quietMs = 700) {
	await page.evaluate(async (quiet) => {
		const w = window as unknown as FlowsWindow;
		while (performance.now() - w.__lastScrollAt < quiet)
			await new Promise((r) => setTimeout(r, 50));
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
	}, quietMs);
}

async function openReader(page: Page) {
	await openBookFromLibrary(page, TITLE);
	return attachProbes(page);
}

async function attachProbes(page: Page) {
	await expect(readerText(page)).toHaveAttribute("data-layout", "scroll");
	const bookId = reader.bookIdFromUrl(page);
	const text = await storedText(page, bookId);
	await installOracle(page, text);
	await page.evaluate(() => {
		const w = window as unknown as FlowsWindow;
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
	return { bookId, text };
}

async function importBook(page: Page) {
	await resetStorage(page);
	await importEpubViaFilePicker(page, {
		buffer: await flowsEpub(),
		fileName: "flows.epub",
		title: TITLE,
	});
	return openReader(page);
}

/** Wheels on and waits until the database holds the word the oracle reads at rest. */
async function readOn(page: Page, bookId: string, deltaY = 700) {
	const box = await readerText(page).boundingBox();
	if (!box) throw new Error("no reader text");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.wheel(0, deltaY);
	await rest(page);
	const word = await oracleTopWord(page);
	await expect.poll(() => dbWord(page, bookId)).toBe(word);
	return word;
}

/** `word` is in the paragraph the view starts with: at most a paragraph below the top word. */
async function expectNearTop(page: Page, word: number, message: string) {
	const top = await oracleTopWord(page);
	expect(top, message).toBeLessThanOrEqual(word);
	expect(word - top, message).toBeLessThan(PARAGRAPH_WORDS);
}

async function openMenu(page: Page) {
	await page.getByRole("button", { name: "More actions" }).click();
	await expect(page.getByRole("menu")).toBeVisible();
}

async function pickMenu(page: Page, name: string) {
	await openMenu(page);
	await page.getByRole("menuitem", { name, exact: true }).click();
	await expect(page.getByRole("menu")).toBeHidden();
}

async function contentsJump(page: Page, chapter: string) {
	await pickMenu(page, "Contents and annotations");
	await page.getByRole("button", { name: chapter }).click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await rest(page);
}

async function switchToPageLayout(page: Page) {
	await page.getByRole("button", { name: "Appearance", exact: true }).click();
	await page
		.locator(".appearance-popover-content")
		.getByRole("group", { name: "Layout", exact: true })
		.getByRole("radio", { name: "Page", exact: true })
		.click();
	await page.keyboard.press("Escape");
	await expect(readerText(page)).toHaveAttribute("data-layout", "page");
}

/** The label and centre of the word in the middle of the view. */
async function wordAtViewMiddle(page: Page) {
	const box = await readerText(page).boundingBox();
	if (!box) throw new Error("no reader text");
	return page.evaluate(
		({ x, y }) => {
			const caret = document.caretPositionFromPoint(x, y);
			const node = caret?.offsetNode;
			const content = node?.textContent ?? "";
			let start = caret?.offset ?? 0;
			while (start > 0 && !/\s/.test(content[start - 1])) start--;
			const end = content.slice(start).search(/\s|$/) + start;
			const range = document.createRange();
			range.setStart(node as Node, start);
			range.setEnd(node as Node, end);
			const r = range.getBoundingClientRect();
			return {
				label: content.slice(start, end),
				x: r.left + r.width / 2,
				y: r.top + r.height / 2,
			};
		},
		{ x: box.x + box.width / 2, y: Math.min(box.y + box.height / 2, 400) },
	);
}

async function rsvpShownWord(page: Page) {
	const parts = await Promise.all(
		[".rsvp-before", ".rsvp-focal", ".rsvp-after"].map(
			async (s) => (await page.locator(s).first().textContent()) ?? "",
		),
	);
	return parts.join("").trim();
}

async function playRsvpAndPause(page: Page, ms: number) {
	await page.getByRole("button", { name: "Switch to RSVP reader" }).click();
	const rsvp = page.getByTestId("reader-rsvp");
	await expect(rsvp).toBeVisible();
	await rsvp.getByRole("button", { name: "Play", exact: true }).click();
	await page.waitForTimeout(ms);
	await rsvp.getByRole("button", { name: "Pause", exact: true }).click();
	await expect(rsvp.getByRole("button", { name: "Play", exact: true })).toBeVisible();
	const shown = await rsvpShownWord(page);
	expect(shown, "RSVP showed a word").toMatch(/^q\d+$/);
	return shown;
}

test.describe("reader flows", () => {
	test("a contents jump browses: Back returns and saves nothing, Read from here saves the chapter", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const { bookId, text } = await importBook(page);
		const read = await readOn(page, bookId);
		const partFour = wordOfLabel(text, `q${CHAPTER_WORDS * 3}`);

		await contentsJump(page, "Part 4");
		await expect(reader.browseBar(page)).toBeVisible();
		const shown = await oracleTopWord(page);
		expect(shown, "the view shows Part 4's start").toBeLessThanOrEqual(partFour);
		expect(partFour - shown, "at most its heading above it").toBeLessThan(5);
		expect(await dbWord(page, bookId), "a jump is a preview").toBe(read);

		const requests = await saveRequests(page);
		await reader.browseBack(page);
		await expect(reader.browseBar(page)).toBeHidden();
		await rest(page);
		expect(await oracleTopWord(page), "Back shows the read word again").toBe(read);
		await page.waitForTimeout(1000);
		expect(await saveRequests(page), "Back writes nothing").toBe(requests);

		await contentsJump(page, "Part 4");
		const belowStrip = await oracleTopWord(page, BROWSE_STRIP_PX);
		expect(belowStrip).toBeGreaterThanOrEqual(shown);
		await reader.readFromHere(page);
		await expect(reader.browseBar(page)).toBeHidden();
		// The place is the first word below the browse strip, which lies over the view's top.
		await expect.poll(() => dbWord(page, bookId)).toBe(belowStrip);
	});

	test("search steps through its hits and saves nothing until read", async ({ page }) => {
		test.setTimeout(120_000);
		const { bookId } = await importBook(page);
		const read = await readOn(page, bookId);

		await pickMenu(page, "Search in book");
		await page.getByPlaceholder("Search in book…").fill("q271");
		await page.getByRole("dialog").getByRole("button").filter({ hasText: "q271" }).first().click();
		const hits = page.getByRole("toolbar", { name: "Search hits" });
		await expect(hits.getByRole("status")).toHaveText("Hit 1 of 11");
		await expect.poll(() => isOnScreen(page, "q271"), "hit 1 is in view").toBe(true);

		await hits.getByRole("button", { name: "Next hit" }).click();
		await expect(hits.getByRole("status")).toHaveText("Hit 2 of 11");
		await expect
			.poll(() => isOnScreen(page, "q2710"), "the next hit, far down, is in view")
			.toBe(true);
		await hits.getByRole("button", { name: "Previous hit" }).click();
		await expect(hits.getByRole("status")).toHaveText("Hit 1 of 11");
		await expect.poll(() => isOnScreen(page, "q271"), "back at hit 1").toBe(true);
		await hits.getByRole("button", { name: "Close search" }).click();
		await expect(hits).toHaveCount(0);
		expect(await dbWord(page, bookId), "a search hit is a preview").toBe(read);
	});

	test("a bookmark toggles from the menu and moves nothing", async ({ page }) => {
		test.setTimeout(120_000);
		const { bookId } = await importBook(page);
		const read = await readOn(page, bookId);
		const requests = await saveRequests(page);

		await pickMenu(page, "Bookmark here");
		await expect
			.poll(() => bookmarkWords(page, bookId), "the bookmark is stored at the word read")
			.toEqual([read]);
		await openMenu(page);
		await expect(page.getByRole("menuitem", { name: "Remove bookmark here" })).toBeVisible();
		await page.getByRole("menuitem", { name: "Remove bookmark here" }).click();
		await openMenu(page);
		await expect(page.getByRole("menuitem", { name: "Bookmark here", exact: true })).toBeVisible();
		await page.keyboard.press("Escape");
		await expect
			.poll(() => bookmarkWords(page, bookId), {
				message: "removing it deletes it once its Undo toast ends",
				timeout: 15_000,
			})
			.toEqual([]);

		expect(await oracleTopWord(page)).toBe(read);
		expect(await saveRequests(page), "bookmarks write no position").toBe(requests);
		expect(await dbWord(page, bookId)).toBe(read);
	});

	test("RSVP reads on from the spot read and the standard view comes back at its word", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const { bookId, text } = await importBook(page);
		const read = await readOn(page, bookId);

		const shown = wordOfLabel(text, await playRsvpAndPause(page, 2500));
		expect(shown, "RSVP played on from the read word").toBeGreaterThan(read);
		await expect.poll(() => dbWord(page, bookId)).toBe(shown);

		await page.getByRole("button", { name: "Switch to standard reader" }).click();
		await expect(page.getByTestId("reader-rsvp")).toHaveCount(0);
		await rest(page);
		await expectNearTop(page, shown, "the standard view opens on RSVP's word");
		await page.waitForTimeout(1500);
		expect(await dbWord(page, bookId), "the switch back keeps it").toBe(shown);
	});

	test("a word tap saves that word and scrolls nothing", async ({ page }) => {
		test.setTimeout(120_000);
		const { bookId, text } = await importBook(page);
		const top = await readOn(page, bookId);

		const tapped = await wordAtViewMiddle(page);
		expect(tapped.label).toMatch(/^q\d+$/);
		const word = wordOfLabel(text, tapped.label);
		expect(word, "the tapped word is below the top word").toBeGreaterThan(top);
		await page.mouse.click(tapped.x, tapped.y);
		await expect.poll(() => dbWord(page, bookId)).toBe(word);
		await rest(page);
		expect(await oracleTopWord(page), "the tap moves no text").toBe(top);
	});

	test("page layout: a side tap turns the page and saves its word, a reload reopens there", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const { bookId, text } = await importBook(page);
		await switchToPageLayout(page);
		await rest(page);
		const first = (await dbWord(page, bookId)) ?? 0;

		const box = await readerText(page).boundingBox();
		if (!box) throw new Error("no reader text");
		await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2);
		await expect
			.poll(async () => (await dbWord(page, bookId)) ?? 0, "the turn saves")
			.toBeGreaterThan(first);
		await rest(page);
		const turned = (await dbWord(page, bookId)) as number;
		const label = labelOfWord(text, turned);
		await expect
			.poll(() => isOnScreen(page, label), `the saved word ${label} is on the turned page`)
			.toBe(true);

		await page.reload();
		await expect(readerText(page)).toHaveAttribute("data-layout", "page", { timeout: 15_000 });
		await expect.poll(() => isOnScreen(page, label), "the reload opens on that page").toBe(true);
		expect(await dbWord(page, bookId)).toBe(turned);
	});

	test("page layout: a touch swipe turns forward and back and saves each page's word; a vertical drag and a swipe select nothing and tap no word", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const { bookId, text } = await importBook(page);
		await switchToPageLayout(page);
		await expect(page.locator(".appearance-popover-content")).toBeHidden();
		await rest(page);
		const box = await readerText(page).boundingBox();
		if (!box) throw new Error("no reader text");
		const y = box.y + box.height / 2;
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
		const swipe = async (fromX: number, dx: number, dy = 0) => {
			await cdp.send("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x: fromX, y }],
			});
			for (let step = 1; step <= 6; step++)
				await cdp.send("Input.dispatchTouchEvent", {
					type: "touchMove",
					touchPoints: [{ x: fromX + (dx * step) / 6, y: y + (dy * step) / 6 }],
				});
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		};
		const first = (await dbWord(page, bookId)) ?? 0;
		await swipe(box.x + box.width * 0.7, -150);
		await expect
			.poll(async () => (await dbWord(page, bookId)) ?? 0, "the swipe left saves the next page")
			.toBeGreaterThan(first);
		await rest(page);
		const turned = (await dbWord(page, bookId)) as number;
		await expect
			.poll(() => isOnScreen(page, labelOfWord(text, turned)), "the saved word is on the page")
			.toBe(true);
		expect(await page.evaluate(() => document.getSelection()?.isCollapsed ?? true)).toBe(true);
		await expect(page.locator("[data-selection-bar]")).toHaveCount(0);

		const requests = await saveRequests(page);
		await swipe(box.x + box.width * 0.5, -20, 200);
		await rest(page);
		expect(await dbWord(page, bookId), "a vertical drag saves nothing").toBe(turned);
		expect(await saveRequests(page), "a vertical drag sends no save").toBe(requests);

		await swipe(box.x + box.width * 0.3, 150);
		await expect
			.poll(async () => (await dbWord(page, bookId)) ?? 0, "the swipe right saves the page before")
			.toBeLessThan(turned);
		await rest(page);
		expect(await page.evaluate(() => document.getSelection()?.isCollapsed ?? true)).toBe(true);
		await expect(page.locator("[data-selection-bar]")).toHaveCount(0);
		await cdp.detach();
	});

	test("a reload reopens the book at the word read", async ({ page }) => {
		test.setTimeout(120_000);
		const { bookId } = await importBook(page);
		const read = await readOn(page, bookId, 1400);

		await page.reload();
		await attachProbes(page);
		await expectNearTop(page, read, "the reload opens on the read word");
		expect(await dbWord(page, bookId)).toBe(read);
	});

	test("a font change keeps the read word on the top line and saves nothing", async ({ page }) => {
		test.setTimeout(120_000);
		const { bookId } = await importBook(page);
		const read = await readOn(page, bookId, 1400);
		const requests = await saveRequests(page);

		await reader.increaseFontSize(page);
		await page.keyboard.press("Escape");
		await expect(page.locator(".appearance-popover-content")).toBeHidden();
		await rest(page);
		await expectNearTop(page, read, "the read word stays on the top line");
		await page.waitForTimeout(1000);
		expect(await saveRequests(page), "a relayout writes nothing").toBe(requests);
		expect(await dbWord(page, bookId)).toBe(read);
	});

	test("N10: an idle reader follows another device's position; one playing RSVP keeps its own", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const { bookId, text } = await importBook(page);
		const remote = wordOfLabel(text, `q${CHAPTER_WORDS * 2}`);
		await page.evaluate(
			([id, word]) =>
				(window as unknown as FlowsWindow).__lesefluss_e2e_remotePosition?.(id, word, Date.now()),
			[bookId, remote] as const,
		);
		await expect(page.getByText(ADOPTED)).toBeVisible();
		await rest(page);
		await expectNearTop(page, remote, "the idle reader moves to the remote word");
		expect(await dbWord(page, bookId)).toBe(remote);

		await page.getByRole("button", { name: "Switch to RSVP reader" }).click();
		const rsvp = page.getByTestId("reader-rsvp");
		await rsvp.getByRole("button", { name: "Play", exact: true }).click();
		await expect.poll(() => rsvpShownWord(page)).toMatch(/^q\d+$/);
		const ahead = wordOfLabel(text, `q${CHAPTER_WORDS * 5}`);
		await page.evaluate(
			([id, word]) =>
				(window as unknown as FlowsWindow).__lesefluss_e2e_remotePosition?.(id, word, Date.now()),
			[bookId, ahead] as const,
		);
		await expect(page.getByText(KEPT)).toBeVisible();
		await rsvp.getByRole("button", { name: "Pause", exact: true }).click();
		const ours = wordOfLabel(text, await rsvpShownWord(page));
		expect(ours, "RSVP is still near the adopted word").toBeLessThan(remote + CHAPTER_WORDS);
		await expect
			.poll(() => dbWord(page, bookId), { message: "playing RSVP writes its own word back" })
			.toBe(ours);
	});

	test("N10: after following another device's position, leaving the book writes nothing", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const { bookId, text } = await importBook(page);
		const remote = wordOfLabel(text, `q${CHAPTER_WORDS * 2}`);
		const rev = Date.now();
		await page.evaluate(
			([id, word, at]) =>
				(window as unknown as FlowsWindow).__lesefluss_e2e_remotePosition?.(id, word, at),
			[bookId, remote, rev] as const,
		);
		await expect(page.getByText(ADOPTED)).toBeVisible();
		await rest(page);
		await expectNearTop(page, remote, "the idle reader moves to the remote word");
		await page.waitForTimeout(1000);
		const requests = await saveRequests(page);

		await page.goBack();
		await expect(readerText(page)).toHaveCount(0);
		// Past the 2 s release grace, after which a disposed session would write.
		await page.waitForTimeout(2500);

		expect(await saveRequests(page), "leaving sends no save").toBe(requests);
		const row = await page.evaluate(
			(id) => (window as unknown as FlowsWindow).__lesefluss_e2e_readBookRow(id),
			bookId,
		);
		expect(row, "the pull's row, untouched").toMatchObject({
			wordPosition: remote,
			updatedAt: rev,
		});
	});

	test("LESE-261: RSVP with audio on plays the voice, its words follow it, and the pause saves the spoken word", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.addInitScript(() => {
			window.__lesefluss_e2e_fakeTts = true;
		});
		const { bookId, text } = await importBook(page);
		await page.getByRole("button", { name: "Switch to RSVP reader" }).click();
		const rsvp = page.getByTestId("reader-rsvp");
		const listen = rsvp
			.locator(".rsvp-wpm-stepper")
			.getByRole("button", { name: "Listen", exact: true });
		await listen.click();
		await expect(listen).toHaveAttribute("aria-pressed", "true");
		await expect(rsvp.getByRole("button", { name: "Sleep timer" })).toBeVisible();
		const start = wordOfLabel(text, await rsvpShownWord(page));

		await rsvp.getByRole("button", { name: "Play", exact: true }).click();
		await expect
			.poll(() => page.evaluate(() => window.__lesefluss_e2e_tts?.isPlaying() ?? false))
			.toBe(true);
		expect(await page.evaluate(() => window.__lesefluss_e2e_tts?.starts())).toBe(1);
		await page.evaluate(() => window.__lesefluss_e2e_tts?.speak(6));
		await expect.poll(async () => wordOfLabel(text, await rsvpShownWord(page))).toBe(start + 5);
		await expect(page.locator(".read-aloud-controls"), "no second listen bar").toHaveCount(0);

		await rsvp.getByRole("button", { name: "Pause", exact: true }).click();
		await expect
			.poll(() => page.evaluate(() => window.__lesefluss_e2e_tts?.isPlaying() ?? true))
			.toBe(false);
		await expect.poll(() => dbWord(page, bookId)).toBe(start + 5);
	});

	test("LESE-261: leaving RSVP while its voice plays pauses the voice on the spoken word; Listen off hands RSVP back its own play", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.addInitScript(() => {
			window.__lesefluss_e2e_fakeTts = true;
		});
		const { bookId, text } = await importBook(page);
		const tts = <T>(read: (t: NonNullable<Window["__lesefluss_e2e_tts"]>) => T) =>
			page.evaluate(`(${read})(window.__lesefluss_e2e_tts)`) as Promise<T>;
		await page.getByRole("button", { name: "Switch to RSVP reader" }).click();
		const rsvp = page.getByTestId("reader-rsvp");
		const listen = rsvp
			.locator(".rsvp-wpm-stepper")
			.getByRole("button", { name: "Listen", exact: true });
		await listen.click();
		const start = wordOfLabel(text, await rsvpShownWord(page));
		await rsvp.getByRole("button", { name: "Play", exact: true }).click();
		await expect.poll(() => tts((t) => t.isPlaying())).toBe(true);
		await tts((t) => t.speak(8));
		await expect.poll(async () => wordOfLabel(text, await rsvpShownWord(page))).toBe(start + 7);

		await page.getByRole("button", { name: "Switch to standard reader" }).click();
		await expect(rsvp).toHaveCount(0);
		await expect.poll(() => tts((t) => t.isPlaying())).toBe(false);
		await expect.poll(() => dbWord(page, bookId)).toBe(start + 7);
		await rest(page);
		await expectNearTop(page, start + 7, "the standard view opens on the spoken word");

		await page.getByRole("button", { name: "Switch to RSVP reader" }).click();
		await expect(listen).toHaveAttribute("aria-pressed", "true");
		await listen.click();
		await expect(listen).toHaveAttribute("aria-pressed", "false");
		await rsvp.getByRole("button", { name: "Play", exact: true }).click();
		await expect(rsvp.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
		expect(await tts((t) => t.isPlaying()), "RSVP plays on its own").toBe(false);
		expect(await tts((t) => t.starts())).toBe(1);
	});

	test("LESE-261: another device's position taken while RSVP's voice is paused survives leaving RSVP", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.addInitScript(() => {
			window.__lesefluss_e2e_fakeTts = true;
		});
		const { bookId, text } = await importBook(page);
		await page.getByRole("button", { name: "Switch to RSVP reader" }).click();
		const rsvp = page.getByTestId("reader-rsvp");
		await rsvp
			.locator(".rsvp-wpm-stepper")
			.getByRole("button", { name: "Listen", exact: true })
			.click();
		await rsvp.getByRole("button", { name: "Play", exact: true }).click();
		await expect
			.poll(() => page.evaluate(() => window.__lesefluss_e2e_tts?.isPlaying() ?? false))
			.toBe(true);
		await page.evaluate(() => window.__lesefluss_e2e_tts?.speak(4));
		await rsvp.getByRole("button", { name: "Pause", exact: true }).click();
		const remote = wordOfLabel(text, `q${CHAPTER_WORDS * 2}`);
		await page.evaluate(
			([id, word, at]) =>
				(window as unknown as FlowsWindow).__lesefluss_e2e_remotePosition?.(id, word, at),
			[bookId, remote, Date.now()] as const,
		);
		await expect.poll(() => dbWord(page, bookId)).toBe(remote);
		await expect.poll(async () => wordOfLabel(text, await rsvpShownWord(page))).toBe(remote);

		await page.getByRole("button", { name: "Switch to standard reader" }).click();
		await expect(rsvp).toHaveCount(0);
		await page.waitForTimeout(1500);
		expect(await dbWord(page, bookId), "leaving RSVP keeps the taken position").toBe(remote);
	});

	test("N14: resizing the window while RSVP is paused moves no word and saves nothing", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const { bookId, text } = await importBook(page);
		await readOn(page, bookId);
		const shown = await playRsvpAndPause(page, 2000);
		await expect.poll(() => dbWord(page, bookId)).toBe(wordOfLabel(text, shown));
		await page.waitForTimeout(1000);
		const requests = await saveRequests(page);

		await page.setViewportSize({ width: 700, height: 600 });
		await page.waitForTimeout(800);
		await page.setViewportSize(PHONE);
		await page.waitForTimeout(1500);

		expect(await rsvpShownWord(page), "RSVP shows the same word").toBe(shown);
		expect(await saveRequests(page), "a resize writes nothing").toBe(requests);
		expect(await dbWord(page, bookId)).toBe(wordOfLabel(text, shown));

		const display = page.locator(".rsvp-display");
		const paused = Number(await display.getAttribute("data-word-index"));
		await display.hover();
		for (let i = 0; i < 5; i++) await page.mouse.wheel(0, 100);
		await expect
			.poll(
				async () => Number(await display.getAttribute("data-word-index")),
				"a scrub still moves the word",
			)
			.toBeGreaterThan(paused);
	});
});
