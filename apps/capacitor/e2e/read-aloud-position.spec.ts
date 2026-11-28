import { expect, type Page, test } from "@playwright/test";
import { bigBookFixture } from "./helpers/big-book";
import { openBookFromLibrary, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

// A phone-width reader: these cover single-page mechanics, and the spread starts at 900px.
test.use({ viewport: { width: 420, height: 800 } });

/**
 * Read-aloud owns the position only while it plays. Paused, the reader's own
 * moves are reading and are saved; stopped after looking away while it played,
 * the spoken word stays saved and the view browses. Runs on the DEV fake Tts
 * engine, which speaks only when the test says so.
 */

type Mode = "scroll" | "page";

async function dragWithoutLifting(page: Page, distance: number) {
	const box = await reader.text(page).boundingBox();
	if (!box) throw new Error("No reader view");
	const x = box.x + box.width / 2;
	// Above the docked player: a drag that starts on its buttons scrolls nothing.
	const player = await page.locator(".read-aloud-controls").boundingBox();
	const y = Math.min(box.y + box.height * 0.85, (player?.y ?? Number.POSITIVE_INFINITY) - 8);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
	// A toast (the pause's) may still cover the spot: a drag that starts on it scrolls nothing.
	await expect
		.poll(() =>
			reader
				.text(page)
				.evaluate((text, at) => text.contains(document.elementFromPoint(at.x, at.y)), { x, y }),
		)
		.toBe(true);
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
	for (let step = 1; step <= 20; step++) {
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: [{ x, y: y - (distance * step) / 20 }],
		});
		await page.waitForTimeout(16);
	}
}

async function openListening(page: Page, mode: Mode, { paragraphs }: { paragraphs?: number } = {}) {
	await page.addInitScript(() => {
		window.__lesefluss_e2e_fakeTts = true;
	});
	const title = await seedFixture(
		page,
		bigBookFixture(paragraphs ? { paragraphCount: paragraphs } : {}),
		"big.epub",
	);
	await openBookFromLibrary(page, title);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	if (mode === "page") await reader.setPaginationStyle(page, "page");
	await reader.startListening(page);
	await expect.poll(() => page.evaluate(() => window.__lesefluss_e2e_tts?.starts() ?? 0)).toBe(1);
}

const speak = (page: Page, words: number) =>
	page.evaluate((words) => {
		const tts = window.__lesefluss_e2e_tts;
		if (!tts) throw new Error("No fake Tts engine (DEV build, flag set before load?)");
		tts.speak(words);
	}, words);

const readAloudSaves = (page: Page) =>
	page.evaluate(
		() => window.__lesefluss_e2e_saveLog?.filter((s) => s.source === "read-aloud").length ?? 0,
	);

/** Pauses with the player's button; returns the spoken word the pause saved. */
async function pause(page: Page): Promise<number> {
	const saves = await readAloudSaves(page);
	await page.getByRole("button", { name: "Pause listening" }).first().click();
	await expect.poll(() => readAloudSaves(page)).toBeGreaterThan(saves);
	await reader.waitPositionQuiet(page);
	return page.evaluate(
		() =>
			window.__lesefluss_e2e_saveLog?.findLast((s) => s.source === "read-aloud")?.word ??
			Number.NaN,
	);
}

/** The reader's own move: a wheel in scroll mode, a key turn in page mode. Waits for its settle. */
async function move(page: Page, mode: Mode) {
	const settles = await reader.settleCount(page);
	if (mode === "scroll") await reader.wheel(page, 1200);
	else {
		await reader.blurFocusedControl(page);
		await page.keyboard.press("ArrowRight");
	}
	await reader.waitForSettleAbove(page, settles);
	await reader.waitPositionQuiet(page);
}

/**
 * Reads on by eye at the browsed spot until browse commits it. The clock must be
 * installed: it skips the two-minute resume rule in 45 s steps.
 */
async function waitForAutoCommitToast(page: Page) {
	const toast = page.getByText(/Reading position moved to \d+%/);
	for (let i = 0; i < 8 && !(await toast.isVisible()); i++) {
		await page.clock.fastForward(45_000);
		const settles = await reader.settleCount(page);
		await reader.wheel(page, 150);
		await reader.waitForSettleAbove(page, settles);
	}
	await expect(toast).toBeVisible();
}

/** While the player shows, its own bar stands in for the browse strip. */
const notFollowing = (page: Page) => page.getByRole("group", { name: "Not following the voice" });

const savedWord = async (page: Page) =>
	(await reader.savedRow(page, reader.bookIdFromUrl(page)))?.wordPosition;

for (const mode of ["scroll", "page"] as const) {
	test(`${mode}: paused, the reader's move is saved, and stopping doesn't put the spoken word back`, async ({
		page,
	}) => {
		await openListening(page, mode);
		await speak(page, 30);
		const spoken = await pause(page);

		await move(page, mode);
		const read = await reader.lastSavedWord(page);
		expect(read, "the move was saved").not.toBe(spoken);

		await reader.stopListening(page);
		await reader.waitPositionQuiet(page);
		expect(await savedWord(page)).toBe(read);
	});

	test(`${mode}: stopped after looking away while it played, the spoken word is saved and the view browses`, async ({
		page,
	}) => {
		await openListening(page, mode);
		await speak(page, 30);
		await move(page, mode);
		await speak(page, 3);

		await reader.stopListening(page);
		await reader.waitPositionQuiet(page);

		const spoken = await page.evaluate(
			() => window.__lesefluss_e2e_saveLog?.filter((s) => s.source === "read-aloud").at(-1)?.word,
		);
		expect(await savedWord(page)).toBe(spoken);
		await expect(reader.browseBar(page)).toBeVisible();
		const viewed = await reader.commitReadFromHere(page);
		expect(viewed, "Read from here takes the page that was looked at").not.toBe(spoken);
	});
}

test("playing, the reader's move leaves the position with the voice", async ({ page }) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	const saves = await page.evaluate(() => window.__lesefluss_e2e_saveLog?.length ?? 0);

	await move(page, "scroll");
	await speak(page, 3);
	const spoken = await pause(page);

	const sources = await page.evaluate(
		(from) => (window.__lesefluss_e2e_saveLog ?? []).slice(from).map((s) => s.source),
		saves,
	);
	expect(sources, "only the voice saved").toEqual(sources.map(() => "read-aloud"));
	expect(await savedWord(page)).toBe(spoken);
});

test("play after a move while paused reads from where the reader is", async ({ page }) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	await pause(page);
	await move(page, "scroll");
	const read = await reader.lastSavedWord(page);

	const starts = await page.evaluate(() => window.__lesefluss_e2e_tts?.starts() ?? 0);
	await page.getByRole("button", { name: "Resume listening" }).click();
	await expect
		.poll(() => page.evaluate(() => window.__lesefluss_e2e_tts?.starts() ?? 0))
		.toBe(starts + 1);
	// Three words, so the pause has a word to save that isn't the one already saved.
	await speak(page, 3);

	expect(await pause(page), "the voice started at the reader's word").toBe(read + 2);
});

test("paused, a wheel and a leave before the scroll comes to rest reopen on the scrolled spot", async ({
	page,
}) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	const spoken = await pause(page);
	const settles = await reader.settleCount(page);
	await reader.blurFocusedControl(page);

	// Real input, then gone before the settle: the flush carries the position. A headless
	// wheel ends its scroll in the same frame, so a finger that never lifts holds it open.
	await dragWithoutLifting(page, 600);
	// Read before the leave: the leave's own flush counts as a settle on the new reader.
	expect(await reader.settleCount(page), "left before a settle").toBe(settles);
	const id = await reader.leaveFlushed(page);

	const saved = (await reader.savedRow(page, id))?.wordPosition ?? 0;
	expect(saved).toBeGreaterThan(spoken);
	await openBookFromLibrary(page, "Big Book");
	await expect.poll(() => reader.scrollModeTopWord(page), { timeout: 10_000 }).toBe(saved);
});

// The new reader's resume while detached plays on from the spoken word and leaves the view where the reader looks (VoiceOwner.resume).
test("paused after looking away while it played, the spoken word is saved and the view browses; play from the player carries on with the voice and saves again", async ({
	page,
}) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	await move(page, "scroll");
	await speak(page, 3);

	const spoken = await pause(page);

	expect(await savedWord(page)).toBe(spoken);
	await expect(notFollowing(page)).toBeVisible();

	const starts = await page.evaluate(() => window.__lesefluss_e2e_tts?.starts() ?? 0);
	await page.getByRole("button", { name: "Resume listening" }).click();
	await expect(page.getByRole("button", { name: "Pause listening" }).first()).toBeVisible();
	await speak(page, 3);
	const resumed = await pause(page);
	expect(
		await page.evaluate(() => window.__lesefluss_e2e_tts?.starts() ?? 0),
		"the same session carried on",
	).toBe(starts);
	expect(resumed, "on from the spoken word").toBe(spoken + 3);
	await expect(notFollowing(page)).toBeVisible();
	expect(await savedWord(page)).toBe(resumed);
});

test("paused, a fast long scroll is saved as reading and doesn't enter browse", async ({
	page,
}) => {
	// Long enough for a fast scroll to cover the distance that enters browse.
	await openListening(page, "scroll", { paragraphs: 400 });
	await speak(page, 30);
	await pause(page);

	// Fast and far, as in browse-mode's own case: without read-aloud this browses.
	for (let i = 0; i < 4; i++) {
		await reader.wheel(page, 3000);
		await page.waitForTimeout(400);
	}
	await reader.waitPositionQuiet(page);

	await expect(reader.browseBar(page)).toBeHidden();
	await expect(notFollowing(page)).toHaveCount(0);
	expect(await savedWord(page)).toBe(await reader.lastSavedWord(page));
	expect(
		await page.evaluate(() => window.__lesefluss_e2e_saveLog?.at(-1)?.source),
		"saved as the reader's settle",
	).toBe("settle");
});

test("paused, a word tap moves only the reader: it is saved and the voice stays paused", async ({
	page,
}) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	await pause(page);
	const starts = await page.evaluate(() => window.__lesefluss_e2e_tts?.starts() ?? 0);
	const word = (await reader.scrollModeTopWord(page)) + 40;
	const box = await reader.boxOfWord(page, word);
	if (!box) throw new Error(`word ${word} is not drawn`);

	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	await reader.waitPositionQuiet(page);

	expect(await savedWord(page)).toBe(word);
	expect(await page.evaluate(() => window.__lesefluss_e2e_tts?.starts() ?? 0)).toBe(starts);
	await expect(page.getByRole("button", { name: "Resume listening" })).toBeVisible();
});

test("paused, stepping RSVP words is saved as reading", async ({ page }) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	const spoken = await pause(page);
	await reader.toggleRsvp(page);
	await expect(page.locator(".rsvp-display")).toBeVisible({ timeout: 5000 });

	await reader.blurFocusedControl(page);
	for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
	await reader.waitPositionQuiet(page);

	expect(await savedWord(page)).toBeGreaterThan(spoken);
});

const bySystem = (page: Page, playing: boolean) =>
	page.evaluate((playing) => window.__lesefluss_e2e_tts?.setPlayingBySystem(playing), playing);
const sessionStarts = (page: Page) =>
	page.evaluate(() => window.__lesefluss_e2e_tts?.starts() ?? 0);

test("paused by the system after a glance away, a system resume carries on with the voice and is saved, the view where the reader looks", async ({
	page,
}) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	await move(page, "scroll");
	await speak(page, 3);

	// Earbuds out, then back in.
	const saves = await readAloudSaves(page);
	await bySystem(page, false);
	await expect(notFollowing(page)).toBeVisible();
	// The new reader writes the system pause's word a moment after the pause.
	await expect.poll(() => readAloudSaves(page)).toBeGreaterThan(saves);
	const spokenAtPause = await reader.lastSavedWord(page);
	const starts = await sessionStarts(page);
	await bySystem(page, true);

	await expect(notFollowing(page)).toBeVisible();
	await speak(page, 3);
	const listened = await pause(page);
	expect(await sessionStarts(page), "the same session carried on").toBe(starts);
	expect(listened, "on from where the voice paused").toBe(spokenAtPause + 3);
	expect(await savedWord(page)).toBe(listened);
});

test("paused, moved by the reader, then resumed by the system, reads from where the reader is", async ({
	page,
}) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	await pause(page);
	await move(page, "scroll");
	const read = await reader.lastSavedWord(page);
	const starts = await sessionStarts(page);

	await bySystem(page, true);

	await expect.poll(() => sessionStarts(page)).toBe(starts + 1);
	await speak(page, 3);
	expect(await pause(page), "the voice started at the reader's word").toBe(read + 2);
});

test("paused while looking away, reading on by eye at the browsed spot commits it as without read-aloud", async ({
	page,
}) => {
	// Fakes the clock, so the two-minute resume rule costs no wall time.
	await page.clock.install();
	await openListening(page, "scroll");
	await speak(page, 30);
	await move(page, "scroll");
	await speak(page, 3);
	const spoken = await pause(page);
	await expect(notFollowing(page)).toBeVisible();

	await waitForAutoCommitToast(page);

	await expect(notFollowing(page)).toBeHidden();
	await expect.poll(() => savedWord(page)).toBeGreaterThan(spoken);
});

test("paused while looking away, a glance at the browsed spot saves nothing", async ({ page }) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	await move(page, "scroll");
	await speak(page, 3);
	const spoken = await pause(page);

	const settles = await reader.settleCount(page);
	await reader.wheel(page, 150);
	await reader.waitForSettleAbove(page, settles);
	await reader.wheel(page, 150);
	await reader.waitPositionQuiet(page);

	await expect(notFollowing(page)).toBeVisible();
	expect(await savedWord(page)).toBe(spoken);
});

test("paused while looking away, Undo of the auto-commit makes play read from the undone spot", async ({
	page,
}) => {
	await page.clock.install();
	await openListening(page, "scroll");
	await speak(page, 30);
	await move(page, "scroll");
	await speak(page, 3);
	const spoken = await pause(page);

	await waitForAutoCommitToast(page);
	await page.getByRole("button", { name: "Undo" }).click();
	await expect.poll(() => savedWord(page)).toBe(spoken);

	// The undone spot is the voice's own word, so play carries on from it in the same session.
	const starts = await sessionStarts(page);
	await page.getByRole("button", { name: "Resume listening" }).click();
	await speak(page, 3);
	expect(await pause(page), "the voice carried on from the undone spot").toBe(spoken + 3);
	expect(await sessionStarts(page), "the same session carried on").toBe(starts);
});

test("paused while looking away, Back to voice makes play read from where it went back to", async ({
	page,
}) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	await move(page, "scroll");
	await speak(page, 3);
	const spoken = await pause(page);
	await reader.wheel(page, 150);
	await reader.waitPositionQuiet(page);

	// The voice's bar stands in for the browse bar; its Back to voice is the way back.
	await notFollowing(page).getByRole("button", { name: "Back to voice" }).click();
	await expect(reader.browseBar(page)).toBeHidden();
	await expect(notFollowing(page)).toHaveCount(0);
	await reader.waitPositionQuiet(page);

	// Back went to the voice's own word, so play carries on from it in the same session.
	const starts = await sessionStarts(page);
	await page.getByRole("button", { name: "Resume listening" }).click();
	await speak(page, 3);
	expect(await pause(page), "the voice carried on where Back went").toBe(spoken + 3);
	expect(await sessionStarts(page), "the same session carried on").toBe(starts);
	expect(await savedWord(page)).toBe(spoken + 3);
});

test("Undo of a paused auto-commit tapped after play resumed moves the voice to the undone spot", async ({
	page,
}) => {
	await page.clock.install();
	await openListening(page, "scroll");
	await speak(page, 30);
	await move(page, "scroll");
	await speak(page, 3);
	const spoken = await pause(page);

	await waitForAutoCommitToast(page);
	const starts = await sessionStarts(page);
	await page.getByRole("button", { name: "Resume listening" }).click();
	await expect.poll(() => sessionStarts(page)).toBe(starts + 1);
	await speak(page, 3);

	await page.getByRole("button", { name: "Undo" }).click();
	// The voice's move to the tapped spot is debounced.
	await page.clock.runFor(2000);
	await expect.poll(() => sessionStarts(page)).toBe(starts + 2);
	await speak(page, 3);
	expect(await pause(page), "the voice restarted at the undone spot").toBe(spoken + 2);
	expect(await savedWord(page)).toBe(spoken + 2);
});

test("paused while following the voice, a scroll the reader didn't make saves nothing", async ({
	page,
}) => {
	await openListening(page, "scroll");
	await speak(page, 30);
	const spoken = await pause(page);

	// Under half a screen: a longer one is saved as a foreign scroll (I18, e2e/position/foreign-scroll.spec.ts).
	const settles = await reader.settleCount(page);
	await reader.scrollWithoutInput(page, 200);
	await reader.waitForSettleAbove(page, settles);
	await reader.waitPositionQuiet(page);

	expect(await savedWord(page)).toBe(spoken);
	const starts = await sessionStarts(page);
	await page.getByRole("button", { name: "Resume listening" }).click();
	await speak(page, 3);
	expect(await pause(page), "the voice carried on where it paused").toBe(spoken + 3);
	expect(await sessionStarts(page), "the same session carried on").toBe(starts);
});

test("playing, a scroll the reader didn't make keeps the view following the voice", async ({
	page,
}) => {
	await openListening(page, "scroll");
	await speak(page, 30);

	const settles = await reader.settleCount(page);
	await reader.scrollWithoutInput(page, 400);
	await reader.waitForSettleAbove(page, settles);
	await reader.waitPositionQuiet(page);

	// Still following: the next words bring the view back to the voice.
	await speak(page, 3);
	const spoken = await pause(page);
	const viewHeight = page.viewportSize()?.height ?? 0;
	await expect.poll(() => reader.wordLineOffsetFromTop(page, spoken)).toBeGreaterThanOrEqual(0);
	expect(await reader.wordLineOffsetFromTop(page, spoken)).toBeLessThan(viewHeight * 0.7);
	await expect(page.getByRole("group", { name: "Not following the voice" })).toHaveCount(0);
});

for (const key of [" ", "ArrowDown"]) {
	test(`paused while following the voice, scrolling on with ${key === " " ? "Space" : key} saves where the reader went`, async ({
		page,
	}) => {
		await openListening(page, "scroll");
		await speak(page, 30);
		const spoken = await pause(page);

		const settles = await reader.settleCount(page);
		await reader.blurFocusedControl(page);
		await page.keyboard.press(key);
		await reader.waitForSettleAbove(page, settles);
		await reader.waitPositionQuiet(page);

		const top = await reader.scrollModeTopWord(page);
		expect(top).toBeGreaterThan(spoken);
		expect(await savedWord(page)).toBe(top);
	});
}

// TASK-221: a tap or key turn has no drag that detaches; a word spoken while the
// page still slides used to follow the voice back to the page just left.
type Turn = "next tap" | "ArrowRight" | "prev tap" | "ArrowLeft";

async function tapPageEdge(page: Page, edge: "prev" | "next") {
	const box = await reader.text(page).boundingBox();
	if (!box) throw new Error("No page view");
	const x = edge === "prev" ? box.x + 4 : box.x + box.width - 4;
	await page.mouse.click(x, box.y + box.height / 2);
}

async function turnPage(page: Page, turn: Turn) {
	if (turn === "next tap" || turn === "prev tap") {
		await tapPageEdge(page, turn === "next tap" ? "next" : "prev");
		return;
	}
	await reader.blurFocusedControl(page);
	await page.keyboard.press(turn);
}

for (const turn of ["next tap", "ArrowRight", "prev tap", "ArrowLeft"] as const) {
	const isBack = turn === "prev tap" || turn === "ArrowLeft";
	test(`page: playing, a ${turn} turn with a word spoken mid-slide stays on the new page and leaves the position with the voice`, async ({
		page,
	}) => {
		await openListening(page, "page");
		await speak(page, 30);
		// A turn back needs a page behind: the voice carries the view onto a later one.
		const firstPage = await reader.pageModeFirstVisibleWord(page);
		for (let i = 0; isBack && i < 20; i++) {
			if ((await reader.pageModeFirstVisibleWord(page)) !== firstPage) break;
			await speak(page, 40);
		}
		await reader.waitPositionQuiet(page);
		const before = await reader.pageModeFirstVisibleWord(page);
		if (isBack) expect(before, "the voice turned the page").toBeGreaterThan(firstPage);
		const saves = await page.evaluate(() => window.__lesefluss_e2e_saveLog?.length ?? 0);

		const settles = await reader.settleCount(page);
		await turnPage(page, turn);
		const wasSliding = await page.evaluate(() => {
			const wrapper = document.querySelector<HTMLElement>(
				"[data-testid=labs-reader-text] .lf-pages-clip > *",
			);
			const sliding = (wrapper?.getAnimations().length ?? 0) > 0;
			window.__lesefluss_e2e_tts?.speak(1);
			return sliding;
		});
		expect(wasSliding, "the word was spoken while the page slid").toBe(true);
		await reader.waitForSettleAbove(page, settles);
		await reader.waitPositionQuiet(page);

		const turned = await reader.pageModeFirstVisibleWord(page);
		if (isBack) expect(turned, "the turn went back").toBeLessThan(before);
		else expect(turned, "the turn went forward").toBeGreaterThan(before);
		await expect(page.getByRole("group", { name: "Not following the voice" })).toBeVisible();

		await speak(page, 3);
		await reader.waitPositionQuiet(page);
		expect(
			await reader.pageModeFirstVisibleWord(page),
			"the voice doesn't pull the view back",
		).toBe(turned);

		const spoken = await pause(page);
		const sources = await page.evaluate(
			(from) => (window.__lesefluss_e2e_saveLog ?? []).slice(from).map((s) => s.source),
			saves,
		);
		expect(sources, "only the voice saved").toEqual(sources.map(() => "read-aloud"));
		expect(await savedWord(page)).toBe(spoken);
	});
}

test("page: paused on the last page, a tap past the end turns nothing, saves nothing, and play carries on with the voice", async ({
	page,
}) => {
	await openListening(page, "page", { paragraphs: 3 });
	const lastWord = await reader.lastWordPositionIn(reader.text(page));
	await speak(page, 30);
	await expect
		.poll(() => reader.pageModeVisibleWords(page), "the voice is on the last page")
		.toContain(lastWord);
	const spoken = await pause(page);
	expect(
		await reader.pageModeFirstVisibleWord(page),
		"the voice is not at the page top",
	).toBeLessThan(spoken);
	const saves = await page.evaluate(() => window.__lesefluss_e2e_saveLog?.length ?? 0);
	const starts = await sessionStarts(page);

	await tapPageEdge(page, "next");
	await reader.waitPositionQuiet(page);
	expect(
		await page.evaluate(() => window.__lesefluss_e2e_saveLog?.length ?? 0),
		"the edge tap saved nothing",
	).toBe(saves);

	await page.getByRole("button", { name: "Resume listening" }).click();
	await speak(page, 1);
	expect(await pause(page), "play carried on from the spoken word").toBe(spoken + 1);
	expect(await sessionStarts(page), "the same session carried on").toBe(starts);
});
