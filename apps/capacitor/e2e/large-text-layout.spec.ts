import { expect, type Page, type Route, test } from "@playwright/test";
import type { OwnSocialProfile, ProfileView } from "../../../packages/core/src/social";
import { buildStardict, filesOf } from "../src/services/dictionaries/__tests__/stardict-fixture";
import { MOCK_EMAIL, mockPasswordSignIn, mockSessionAndSync } from "./helpers/auth-mock";
import { BIG_BOOK_TITLE, seedBigBook } from "./helpers/big-book";
import { textLayoutProblems, textLayoutProblemsWhileScrolling } from "./helpers/layout-check";
import { stubPiano } from "./helpers/piano";
import { openBookFromLibrary, resetStorage } from "./helpers/seed";
import { emulateTextZoom, zoomedSizes } from "./helpers/text-zoom";
import { reader } from "./page-objects/reader";

/**
 * No text runs off screen, out of its button, into other text, or is cut or
 * truncated past half, at Android's largest system font scale (200 %, which
 * WebView applies as textZoom) on a Pixel-sized phone, and at 100 % on the
 * narrowest common phone (360 px), where the large-scale fixes must not kick in.
 * Motion is reduced so no sheet is caught mid-slide.
 */

test.use({ contextOptions: { reducedMotion: "reduce" } });

const SETTINGS_PAGES = [
	"",
	"general",
	"appearance",
	"reader",
	"dictionaries",
	"read-aloud",
	"rsvp",
	"export",
	"notifications",
	"sync",
	"social",
	"device",
	"licenses",
	"ambient-sound",
	"speed",
	"storage",
	"search",
	"goals",
	"diagnostics",
	"social/visibility",
];

const OWN_PROFILE: OwnSocialProfile = {
	userId: "user-1",
	handle: "mock_reader",
	handleChangedAt: null,
	name: "Mock Reader",
	bio: null,
	avatarUrl: null,
	hasAccountPicture: false,
	visibility: "friends",
	showCurrentlyReading: true,
	showFinished: true,
	showStats: true,
	showHighlights: true,
	showMilestones: true,
	feedEnabled: true,
	shareLiveReading: true,
	timeZone: "Europe/Berlin",
};

const OWN_PROFILE_VIEW: ProfileView = {
	header: {
		identity: { userId: "user-1", handle: "mock_reader", name: "Mock Reader", avatarUrl: null },
		relation: "friend",
		friendsSince: null,
	},
	sections: {
		selectedStats: {
			period: "year",
			booksFinished: 12,
			wordsRead: 1_234_567,
			readingTimeMs: 200_000_000,
			readingSpeedWpm: 310,
			currentStreakDays: 21,
		},
	},
};

const SCALES = [
	{ name: "200 % on a 390 px phone", factor: 2, viewport: { width: 390, height: 844 } },
	{ name: "100 % on a 360 px phone", factor: 1, viewport: { width: 360, height: 740 } },
];

/** Every catalog endpoint Explore's landing touches, answered with one shelf. */
async function mockCatalog(page: Page) {
	const book = {
		id: "gutenberg:4242",
		source: "gutenberg",
		title: "A Rather Long Title for a Public-Domain Ghost Story Collection",
		author: "Mock Author",
		language: "en",
		subjects: ["Ghost stories"],
		summary: null,
		coverUrl: null,
		hasEpub: true,
	};
	const json = (route: Route, body: unknown) =>
		route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
	await page.route("https://catalog.lesefluss.app/**", (route) => {
		const path = new URL(route.request().url()).pathname;
		if (path === "/languages")
			return json(route, { total: 1, languages: [{ code: "en", count: 1 }] });
		if (path === "/genres") {
			return json(route, {
				lang: "en",
				genres: [{ id: "horror", label: "Horror & Gothic", count: 1 }],
			});
		}
		if (path === "/landing") {
			return json(route, {
				lang: "en",
				featured_se: [],
				classics: [book],
				most_read: [book],
				genres: [{ id: "horror", label: "Horror & Gothic", books: [book] }],
			});
		}
		if (path.startsWith("/shelves/random")) return json(route, { results: [book] });
		if (path === "/tags") return json(route, { lang: "en", total: 0, tags: [] });
		return route.fulfill({ status: 404, body: "" });
	});
}

/** A long name, so its row wraps at 200 % (LESE-416.3), and a language, so its picker shows a real word that must not break. */
async function importDictionary(page: Page) {
	const fixture = buildStardict({
		name: "Großes Wörterbuch der deutschen Gegenwartssprache",
		lang: "en",
		words: [["Apfel", "eine Frucht"]],
	});
	const files = await Promise.all(
		filesOf(fixture).map(async (file) => ({
			name: file.name,
			mimeType: "application/octet-stream",
			buffer: Buffer.from(await file.arrayBuffer()),
		})),
	);
	await page.getByTestId("dictionary-add-file").setInputFiles(files);
	await expect(
		page.getByTestId("dictionary-row").filter({ hasText: "Großes Wörterbuch" }),
	).toBeVisible();
}

const FONT_FIXTURE = new URL(
	"../src/services/export/drawings/__tests__/fixtures/noto-sans-hebrew-subset.ttf",
	import.meta.url,
).pathname;

/**
 * Words split over two lines although their row or card has room for them (LESE-416.3): a box
 * squeezed by its neighbours, such as icons over a font card's sample, splits a word it need not.
 */
function midWordBreaks(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const found: string[] = [];
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const box = node.parentElement;
			if (!box || box.closest("[aria-hidden=true], script, style")) continue;
			const row = box.closest("button, a, label, li, [role]") ?? box;
			const rowStyle = getComputedStyle(row);
			let rowRoom =
				row.clientWidth -
				Number.parseFloat(rowStyle.paddingLeft) -
				Number.parseFloat(rowStyle.paddingRight);
			// A chevron or switch beside the text in the row's flow takes its room for good; an icon
			// laid over it (absolute) does not.
			if (box.parentElement === row && rowStyle.display.includes("flex"))
				for (const sibling of row.children)
					if (sibling !== box && !/absolute|fixed/.test(getComputedStyle(sibling).position))
						rowRoom -=
							sibling.getBoundingClientRect().width + (Number.parseFloat(rowStyle.columnGap) || 0);
			const room = Math.max(box.getBoundingClientRect().width, rowRoom);
			// A break after a hyphen or slash is a break between words, as in "lesefluss-theme".
			for (const word of (node.textContent ?? "").matchAll(/[^\s/-]+[/-]?/g)) {
				const range = document.createRange();
				range.setStart(node, word.index);
				range.setEnd(node, word.index + word[0].length);
				const rects = [...range.getClientRects()].filter((r) => r.width > 0);
				const width = rects.reduce((sum, r) => sum + r.width, 0);
				if (rects.length > 1 && width < room - 1) found.push(word[0]);
			}
		}
		return found;
	});
}

/** A font card's name split mid-word, or its rename or remove button over the "Aa" sample (LESE-416.3, M7). */
function fontCardProblems(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const found: string[] = [];
		for (const card of document.querySelectorAll<HTMLElement>("button[aria-pressed]")) {
			const [sample, name] = card.children;
			if (sample?.textContent !== "Aa" || !name) continue;
			const label = name.textContent ?? "";
			for (const word of label.matchAll(/\S+/g)) {
				const range = document.createRange();
				const text = name.firstChild;
				if (!text) continue;
				range.setStart(text, word.index);
				range.setEnd(text, word.index + word[0].length);
				if ([...range.getClientRects()].filter((r) => r.width > 0).length > 1)
					found.push(`${label}: "${word[0]}" split`);
			}
			const at = sample.getBoundingClientRect();
			for (const icon of card.parentElement?.querySelectorAll(":scope > button") ?? []) {
				if (icon === card) continue;
				const r = icon.getBoundingClientRect();
				const covers =
					r.left < at.right && r.right > at.left && r.top < at.bottom && r.bottom > at.top;
				if (covers) found.push(`${label}: ${icon.getAttribute("aria-label")} over the sample`);
			}
		}
		return found;
	});
}

const STATS_TABS = [
	{ search: "", shown: "Set a reading goal" },
	{ search: "?tab=speed", shown: "Personal bests" },
	{ search: "?tab=sessions", shown: "No stats yet" },
];

/** Two weeks of reading and RSVP and a speed test, so every section of the stats tabs shows. */
async function addReadingHistory(page: Page) {
	await page.evaluate(async () => {
		const db = window.__lesefluss_e2e_db;
		if (!db) throw new Error("No __lesefluss_e2e_db hook");
		const [book] = await db.query("SELECT id FROM books");
		const now = Date.now();
		for (let i = 0; i < 28; i++) {
			const [mode, wpm] = i % 2 ? ["rsvp", 400] : ["scroll", 250];
			const start = now - (i + 1) * 12 * 3_600_000;
			const minutes = 20;
			await db.execute(
				`INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, wpm_avg, updated_at)
				 VALUES ('s${i}', '${book.id}', '${mode}', ${start}, ${start + minutes * 60_000}, ${minutes * 60_000}, ${minutes * Number(wpm)}, 0, 100, ${wpm}, ${start})`,
			);
		}
		await db.execute(
			`INSERT INTO speed_tests (id, reading_wpm, passage_id, created_at, updated_at) VALUES ('t1', 300, 'p1', ${now}, ${now})`,
		);
	});
}

async function expectFits(page: Page, what: string, root?: string) {
	const problems = root
		? await textLayoutProblems(page, root)
		: await textLayoutProblemsWhileScrolling(page);
	expect(problems, what).toEqual([]);
}

for (const scale of SCALES) {
	test.describe(scale.name, () => {
		test.use({ viewport: scale.viewport });

		test.beforeEach(async ({ page }) => {
			await emulateTextZoom(page, scale.factor);
		});

		for (const history of [false, true]) {
			test(`every stats tab fits ${history ? "with" : "without"} a reading history`, async ({
				page,
			}) => {
				await seedBigBook(page);
				if (history) await addReadingHistory(page);
				for (const { search, shown } of STATS_TABS) {
					const route = `/tabs/stats${search}`;
					await page.goto(route);
					if (history && search === "?tab=sessions")
						await expect(page.getByText(BIG_BOOK_TITLE).first()).toBeVisible();
					else await expect(page.getByText(shown).first()).toBeVisible();
					await expectFits(page, route);
					if (history && search === "?tab=speed") {
						const right = (el: Element) => el.getBoundingClientRect().right;
						const card = page.getByTestId("speed-test-card");
						expect(
							await card.getByTestId("speed-test-button").evaluate(right),
							"Test my speed ends inside its card",
						).toBeLessThanOrEqual(await card.evaluate(right));
					}
				}
			});
		}

		test("the sessions of one book fit, its title cut in the filter, and so does selecting", async ({
			page,
		}) => {
			await seedBigBook(page);
			await addReadingHistory(page);
			const title = "The Remarkably Long Title of a Book About a Great Many Things";
			const id = await page.evaluate(async (title) => {
				const db = window.__lesefluss_e2e_db;
				if (!db) throw new Error("No __lesefluss_e2e_db hook");
				await db.execute(`UPDATE books SET title = '${title}'`);
				const [book] = await db.query("SELECT id FROM books");
				return String(book.id);
			}, title);
			// Quoted as the router writes it: it reads a bare id of digits only as a number.
			await page.goto(`/tabs/stats?tab=sessions&book=${encodeURIComponent(JSON.stringify(id))}`);
			await expect(page.getByRole("button", { name: "Delete all 28 sessions" })).toBeVisible();
			const problems = async () =>
				(await textLayoutProblemsWhileScrolling(page)).filter(
					(p) => !(p.startsWith("truncated") && p.includes(title.slice(0, 20))),
				);
			expect(await problems(), "one book's sessions").toEqual([]);
			const arrow = page.getByRole("button", { name: title, exact: true }).locator("svg");
			expect((await arrow.boundingBox())?.width, "the chip keeps its arrow").toBe(
				16 * scale.factor,
			);
			await page.getByRole("button", { name: "Select", exact: true }).click();
			await expect(page.getByRole("toolbar", { name: "Selection" })).toBeVisible();
			expect(await problems(), "while selecting").toEqual([]);
		});

		test("onboarding fits", async ({ page }) => {
			await resetStorage(page);
			await page.goto("/");
			await page.waitForURL(/\/onboarding/);
			await expect(page.getByRole("button", { name: "Skip setup" })).toBeVisible();
			await expectFits(page, "onboarding");
		});

		test("the library, stats, explore and every settings page fit", async ({ page }) => {
			test.setTimeout(120_000);
			await mockCatalog(page);
			await seedBigBook(page);
			for (const route of ["/tabs/library", "/tabs/stats"]) {
				await page.goto(route);
				await expect(page.locator("nav").last()).toBeVisible();
				expect((await zoomedSizes(page)).root, "the zoom took").toBe(`${16 * scale.factor}px`);
				await expectFits(page, route, undefined);
			}
			await page.goto("/tabs/social");
			await expect(page.getByText("Any book you like")).toBeVisible();
			await expectFits(page, "/tabs/social signed out", undefined);
			await page.goto("/tabs/explore");
			await expect(page.getByText("Mock Author").first()).toBeVisible();
			await expectFits(page, "/tabs/explore", undefined);
			for (const sub of SETTINGS_PAGES) {
				const route = `/tabs/settings/${sub}`;
				await page.goto(route);
				await expect(page.locator("header h1").first()).toBeVisible();
				if (sub === "dictionaries") {
					await expect(page.getByTestId("dictionaries-empty")).toBeVisible();
					await expectFits(page, `${route} empty`, undefined);
					await importDictionary(page);
					// A reload drops the import's toast, which would sit over the list.
					await page.reload();
					await expect(
						page.getByTestId("dictionary-row").filter({ hasText: "Großes Wörterbuch" }),
					).toBeVisible();
					// A picker narrower than its row split "English" at 200 %.
					const languageLines = await page
						.getByRole("button", { name: /^Language of / })
						.evaluate((trigger) => {
							const range = document.createRange();
							range.selectNodeContents(trigger.querySelector("span") ?? trigger);
							return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
						});
					expect(languageLines, "the language name on one line").toBe(1);
				}
				if (sub === "reader") {
					await page.getByTestId("font-add-file").first().setInputFiles(FONT_FIXTURE);
					await expect(page.getByRole("button", { name: /^Rename / })).toBeVisible();
					await page.reload();
					await expect(page.locator("header h1").first()).toBeVisible();
				}
				await expectFits(page, route, undefined);
				if (sub === "ambient-sound") {
					const status = page.locator("[data-mixer-status]");
					expect(
						await status.evaluate((el) => el.scrollWidth - el.clientWidth),
						"the whole status shows",
					).toBeLessThanOrEqual(0);
				}
				if (sub === "reader") expect(await fontCardProblems(page), "font cards").toEqual([]);
				if (["dictionaries", "appearance", "reader"].includes(sub))
					expect(await midWordBreaks(page), `${route} words split mid-word`).toEqual([]);
			}
		});

		test("the ambient sound page fits with a mix on, its sliders wide enough to drag", async ({
			page,
		}) => {
			await stubPiano(page);
			await page.goto("/tabs/settings/ambient-sound");
			await expect(page.locator("[data-music]")).toHaveText(/Piano3 calm pieces.*Download 9 MB/);
			await page.locator("[data-sound=rain]").click();
			const sliders = page.locator("[data-mixer] [data-slot=slider]");
			await expect(sliders).toHaveCount(2);
			await expectFits(page, "ambient sound with rain on", undefined);
			for (const slider of await sliders.all())
				expect((await slider.boundingBox())?.width).toBeGreaterThan(96);
			const status = page.locator("[data-mixer-status]");
			await expect(status).toHaveText("Playing here, then with your next book");
			expect(
				await status.evaluate((el) => el.scrollWidth - el.clientWidth),
				"the whole status shows",
			).toBeLessThanOrEqual(0);
			await expectFits(page, "ambient sound while it plays", undefined);
			const right = (el: Element) => el.getBoundingClientRect().right;
			expect(
				await page.getByRole("button", { name: "Save mix" }).evaluate(right),
				"Save mix ends inside the page",
			).toBeLessThanOrEqual(await page.locator("[data-mixer]").evaluate(right));
			const pianoName = page.locator("[data-music]").getByText("Piano", { exact: true });
			expect(
				await pianoName.evaluate((el) => el.scrollWidth - el.clientWidth),
				"the piano's name is clear of its Download button",
			).toBeLessThanOrEqual(0);
		});

		test("the note that the piano is not available shows whole", async ({ page }) => {
			const piano = await stubPiano(page);
			piano.set({ index: "missing" });
			await page.goto("/tabs/settings/ambient-sound");
			const note = page.locator("[data-music]").getByText("Not available right now");
			await expect(note).toBeVisible();
			expect(await note.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
			await expectFits(page, "ambient sound without the piano");
		});

		test("the settings rows that name a book fit", async ({ page }) => {
			await seedBigBook(page);
			await openBookFromLibrary(page, BIG_BOOK_TITLE);
			await reader.expectLoaded(page);
			await reader.waitOpenSettled(page);
			const saved = reader.waitForNextSave(page);
			await reader.wheel(page, 200);
			await saved;
			await page.getByRole("button", { name: "More actions" }).click();
			await page.getByRole("menuitem", { name: "Book details", exact: true }).click();
			await page.getByTestId("goal-entry").getByRole("button", { name: "Set goal" }).click();
			await page.getByRole("dialog").getByRole("button", { name: "Start goal" }).click();
			await expect(page.getByRole("dialog")).toHaveCount(0);
			for (const { sub, row } of [
				{ sub: "speed", row: "speed-preview" },
				{ sub: "goals", row: "goal-row" },
			]) {
				await page.goto(`/tabs/settings/${sub}`);
				const title = page.getByTestId(row).getByText(/^(Big Book|The Hound of the Baskervilles)$/);
				await expect(title).toBeVisible();
				await title.evaluate((el) => {
					el.textContent = "The Hound of the Baskervilles";
				});
				await expectFits(page, `/tabs/settings/${sub} with a book`, undefined);
				if (scale.factor === 2)
					expect(
						await title.evaluate((el) => el.scrollWidth - el.clientWidth),
						"the whole title shows",
					).toBeLessThanOrEqual(0);
			}
		});

		test("signed in, the account and profile settings pages fit", async ({ page }) => {
			await seedBigBook(page);
			await mockSessionAndSync(page);
			await mockPasswordSignIn(page);
			await page.route("**/api/social/profile", (route) => route.fulfill({ json: OWN_PROFILE }));
			await page.route("**/api/social/profile-view?*", (route) =>
				route.fulfill({ json: OWN_PROFILE_VIEW }),
			);
			await page.goto("/tabs/settings/sync");
			await page.getByRole("button", { name: "Sign in with email and password" }).click();
			await page.getByLabel("Email", { exact: true }).fill(MOCK_EMAIL);
			await page.getByLabel("Password", { exact: true }).fill("hunter22");
			await page.getByRole("button", { name: "Sign in", exact: true }).click();
			await expect(page.getByText(`Signed in as ${MOCK_EMAIL}`)).toBeVisible();
			// The sign-in's toast would read as an overlap.
			await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
			for (const { sub, shown } of [
				{ sub: "sync", shown: page.getByText("Sign out") },
				{ sub: "social", shown: page.getByLabel("Handle") },
				{ sub: "social/visibility", shown: page.getByText("1,234,567").or(page.getByText("1.2M")) },
				{ sub: "", shown: page.locator("header h1").first() },
			]) {
				// A page load would drop the session, which a browser holds in memory only.
				await page.evaluate((to) => history.pushState({}, "", to), `/tabs/settings/${sub}`);
				await expect(page).toHaveURL(new RegExp(`/tabs/settings/${sub}$`));
				await expect(shown, sub).toBeVisible();
				await expectFits(page, `/tabs/settings/${sub} signed in`, undefined);
			}
		});

		test("a toast sits above the tab bar's buttons, centred inside the screen", async ({
			page,
		}) => {
			await seedBigBook(page);
			const toast = page.locator('[data-testid="toast-card"]').first();
			await expect(toast).toBeVisible();
			const toastBox = await toast.boundingBox();
			const tabBarBox = await page.locator("nav[data-toast-clear]").boundingBox();
			expect(toastBox && tabBarBox, "toast and tab bar on screen").toBeTruthy();
			if (!toastBox || !tabBarBox) return;
			expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(tabBarBox.y);
			const width = page.viewportSize()?.width ?? 0;
			expect(toastBox.x).toBeGreaterThanOrEqual(0);
			expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(width);
			expect(Math.abs(toastBox.x + toastBox.width / 2 - width / 2)).toBeLessThanOrEqual(1);
		});

		test("the reader, its popover, sheets, selection toolbar, RSVP and the book page fit", async ({
			page,
		}) => {
			await seedBigBook(page);
			// The import's toast is for the library; over the reader text it would read as an overlap.
			await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
			await openBookFromLibrary(page, BIG_BOOK_TITLE);
			await reader.expectLoaded(page);
			await reader.waitOpenSettled(page);
			expect(await zoomedSizes(page), "the zoom took: root and reading text").toEqual({
				root: `${16 * scale.factor}px`,
				readingText: `${16 * scale.factor}px`,
			});
			await expectFits(page, "reader", "body");

			await reader.openAppearance(page);
			await expectFits(page, "appearance", ".appearance-popover-content");
			await page.keyboard.press("Escape");
			await expect(page.locator(".appearance-popover-content")).toHaveCount(0);

			await reader.openContents(page);
			const sheet = '[data-slot="drawer-content"]';
			await expect(page.locator(sheet)).toBeVisible();
			await expectFits(page, "annotations", sheet);
			await page.keyboard.press("Escape");
			await expect(page.locator(sheet)).toHaveCount(0);

			await reader.selectWords(page, "contains", "enough");
			await expect(page.locator(".selection-toolbar")).toBeVisible();
			await expectFits(page, "selection toolbar", ".selection-toolbar");
			await reader.dismissSelection(page);

			await reader.toggleRsvp(page);
			await expect(page.locator(".rsvp-display")).toBeVisible();
			await expectFits(page, "rsvp", "body");
			await reader.toggleRsvp(page);
			await expect(page.locator(".rsvp-display")).toBeHidden();

			await page.getByRole("button", { name: "More actions" }).click();
			await page.getByRole("menuitem", { name: "Book details", exact: true }).click();
			await page.waitForURL(/\/tabs\/library\/book\//);
			await expectFits(page, "book page", undefined);
			await page.getByTestId("goal-entry").getByRole("button", { name: "Set goal" }).click();
			await expect(page.getByRole("dialog")).toBeVisible();
			await expectFits(page, "goal sheet", '[role="dialog"]');
		});
	});
}

// Between the two scales the value still fits beside the label, but not the arrow after it.
test("the longest sitting's arrow stays right of its value at 130 %", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await emulateTextZoom(page, 1.3);
	await seedBigBook(page);
	await addReadingHistory(page);
	await page.evaluate(() =>
		window.__lesefluss_e2e_db?.execute(
			"UPDATE books SET title = 'The Remarkably Long Title of a Book'",
		),
	);
	await page.goto("/tabs/stats");
	const row = page.getByTestId("record-longest-sitting");
	const arrow = await row.locator("svg").boundingBox();
	const value = await row.getByText(/^20 ?m/).boundingBox();
	if (!arrow || !value) throw new Error("no longest sitting row");
	expect(arrow.x).toBeGreaterThanOrEqual(value.x + value.width);
	expect(arrow.y, "on the value's lines").toBeLessThan(value.y + 2 * value.height);
});

// The controls: each rule of the check fires on a case made to break it.
test("the layout check reports each kind of text that does not fit", async ({ page }) => {
	await page.goto("/");
	await page.setContent(`
		<div style="width:300px;margin-top:40px;font:16px sans-serif">
			<div id="overlap" style="position:relative;height:20px">
				<span style="position:absolute;left:0">Overlapping</span>
				<span style="position:absolute;left:10px">text</span>
			</div>
			<button id="spill-x" style="width:20px;white-space:nowrap">Spilling label</button>
			<button id="spill-y" style="height:6px;line-height:20px;overflow:visible">Tall</button>
			<div id="clip-x" style="width:30px;overflow:hidden;white-space:nowrap">Clipped sideways</div>
			<div id="clip-y" style="height:8px;overflow:hidden">Clipped below</div>
			<div data-clips-text style="height:8px;overflow:hidden">Clipped on purpose</div>
			<button style="width:20px;white-space:nowrap"><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap">Screen reader only</span></button>
			<div style="width:30px;height:20px;overflow:hidden;white-space:nowrap">Clipped but seen</div>
			<div style="margin-left:280px;white-space:nowrap">Runs off screen</div>
			<button style="margin-left:240px;padding:0 60px 0 0;white-space:nowrap">Wide</button>
			<div style="width:30px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Mostly hidden behind an ellipsis</div>
			<div style="width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Mostly shown</div>
			<div style="width:100px;overflow-x:auto;overflow-y:hidden;white-space:nowrap">A horizontal strip that scrolls sideways past the screen edge on purpose</div>
			<button style="position:relative;display:block;width:200px"><span style="display:inline-block;width:40px;overflow-wrap:anywhere">Squeezed</span><span style="position:absolute;right:0;top:0">icon</span></button>
			<button style="width:40px;overflow-wrap:anywhere">Unfitting</button>
		</div>
		<header style="position:fixed;top:0;left:0;right:0;height:30px;background:#fff">Bar</header>
		<div style="position:fixed;top:4px;left:0">Covered</div>
		<div style="position:fixed;top:450px;left:0;height:60px;width:300px;overflow:auto">
			<div class="sticky" style="position:sticky;top:0;height:20px;background:#fff">Resting</div>
			<div style="margin-top:-18px">Beneath</div>
		</div>
		<div class="sticky" style="position:fixed;top:550px;left:0;height:20px;width:200px;background:#fff">Stuck</div>
		<div style="position:fixed;top:552px;left:0">Passing</div>
		<div style="position:sticky;top:0;height:120px"><div data-toast-clear>Controls</div></div>
		<div style="position:relative;top:-120px;height:0">Progress</div>
		<div data-toast-clear style="position:fixed;top:575px;left:0;height:20px;width:200px">Add book</div>
		<div style="position:fixed;top:577px;left:0">Last row</div>
		<div class="app-scroll" style="position:fixed;top:400px;left:0;width:100px;height:20px;overflow-y:auto"><div style="width:145px;height:40px"></div></div>`);
	await page.setViewportSize({ width: 320, height: 600 });
	const problems = await textLayoutProblems(page);
	const has = (prefix: string, text: string) =>
		problems.some((p) => p.startsWith(prefix) && p.includes(text));
	expect(has("overlap", "Overlapping")).toBe(true);
	expect(has("spills out of its control", "Spilling")).toBe(true);
	expect(has("spills out of its control", "Tall")).toBe(true);
	expect(has("clipped", "Clipped sideways")).toBe(true);
	expect(has("clipped", "Clipped below")).toBe(true);
	expect(has("clipped", "on purpose")).toBe(false);
	// Visually hidden (sr-only) text is for screen readers, not on screen; a small box that
	// still shows part of its text is clipping all the same.
	expect(problems.some((p) => p.includes("Screen reader only"))).toBe(false);
	expect(has("clipped", "Clipped but seen")).toBe(true);
	expect(has("off screen", "Runs off screen")).toBe(true);
	expect(has("off screen", "Wide"), "a button whose label is still on screen").toBe(true);
	expect(has("truncated", "Mostly hidden")).toBe(true);
	expect(has("truncated", "Mostly shown")).toBe(false);
	expect(problems.some((p) => p.includes("horizontal strip"))).toBe(false);
	// A row of swatches has no text to measure; only the sideways scroll tells.
	expect(has("scrolls sideways by 45 px", "div.app-scroll")).toBe(true);
	// Under the fixed header: not on screen, so no collision with its text.
	expect(problems.some((p) => p.includes("Covered"))).toBe(false);
	expect(problems.some((p) => p.includes("Passing"))).toBe(false);
	expect(has("overlap", "Progress"), "controls in a larger sticky box").toBe(true);
	expect(problems.some((p) => p.includes("Last row"))).toBe(false);
	const atEnd = await textLayoutProblems(page, "body", true);
	expect(atEnd.some((p) => p.startsWith("overlap") && p.includes("Last row"))).toBe(true);
	// A sticky row at rest hides nothing by scrolling: text under it is laid out wrong.
	expect(has("overlap", "Resting")).toBe(true);
	const splits = await midWordBreaks(page);
	expect(splits, "a word split in a row with room for it").toContain("Squeezed");
	expect(splits, "a word wider than its whole row").not.toContain("Unfitting");
});

/** Marks the changelog unseen, as an update does, and reloads so What's new opens on its own. */
async function openWhatsNewAfterUpdate(page: Page) {
	await page.evaluate(() =>
		window.__lesefluss_e2e_db?.execute(
			"UPDATE settings SET last_seen_changelog_date = '2026-11-01', onboarding_completed = 1",
		),
	);
	await page.reload();
	await expect(page.getByTestId("whats-new-tile").first()).toBeVisible();
}

for (const { factor, ...viewport } of [
	{ width: 390, height: 844, factor: 2 },
	{ width: 320, height: 640, factor: 2 },
	{ width: 320, height: 640, factor: 1 },
	{ width: 800, height: 360, factor: 2 },
]) {
	test.describe(`leftovers at ${viewport.width}x${viewport.height}, ${factor * 100} % (LESE-442)`, () => {
		test.use({ viewport });
		test.beforeEach(async ({ page }) => {
			await emulateTextZoom(page, factor);
		});

		test("What's new after an update scrolls only up and down and leaves room to read", async ({
			page,
		}) => {
			await seedBigBook(page);
			await openWhatsNewAfterUpdate(page);
			const scroller = page.getByTestId("whats-new-scroll");
			const sideways = () => scroller.evaluate((el) => el.scrollWidth - el.clientWidth);
			expect(await sideways(), "the tiles").toBeLessThanOrEqual(0);
			await page.getByRole("button", { name: /^Also new/ }).click();
			await expect(page.getByTestId("whats-new-also-new")).toBeVisible();
			expect(await sideways(), "the older entries").toBeLessThanOrEqual(0);
			expect(
				await scroller.evaluate((el) => el.clientHeight),
				"room to read the entries",
			).toBeGreaterThan(100);
			await page.getByRole("button", { name: "Got it" }).click();
			await expect(page.getByTestId("whats-new")).toBeHidden();
		});

		test("signed-out Social fits", async ({ page }) => {
			await resetStorage(page);
			await page.goto("/tabs/social");
			const title = page.getByRole("heading", { name: "Reading is better with company" });
			await expect(title).toBeVisible();
			expect(
				await title.evaluate((el) => el.scrollWidth - el.clientWidth),
				"no word is cut",
			).toBeLessThanOrEqual(0);
			expect(
				await title.evaluate((el) => {
					const text = el.firstChild;
					if (!text) throw new Error("the title has no text");
					return [...(text.textContent ?? "").matchAll(/\S+/g)]
						.filter(({ index, 0: word }) => {
							const range = document.createRange();
							range.setStart(text, index);
							range.setEnd(text, index + word.length);
							return range.getClientRects().length > 1;
						})
						.map(([word]) => word);
				}),
				"no word of the title is split",
			).toEqual([]);
			await expectFits(page, "/tabs/social signed out", undefined);
		});

		const LONG_TITLE = "A Rather Long Title for a Public-Domain Ghost Story Collection";
		for (const { name, title, isFinished, hasTest } of [
			{ name: "no book", title: null, isFinished: false, hasTest: false },
			{ name: "a speed test", title: null, isFinished: false, hasTest: true },
			{ name: "a long last-read title", title: LONG_TITLE, isFinished: false, hasTest: false },
			{ name: "a finished last-read book", title: LONG_TITLE, isFinished: true, hasTest: false },
		]) {
			test(`the speed preview keeps its height while it loads, with ${name}`, async ({ page }) => {
				if (title) {
					await seedBigBook(page);
					await openBookFromLibrary(page, BIG_BOOK_TITLE);
					await reader.expectLoaded(page);
				} else await resetStorage(page);
				await page.goto("/tabs/settings");
				await expect(page.getByRole("button", { name: /^What's new/ })).toBeVisible();
				await page.evaluate(
					async ({ title, isFinished, hasTest }) => {
						const db = window.__lesefluss_e2e_db;
						if (!db) throw new Error("No __lesefluss_e2e_db hook");
						if (title)
							await db.execute(
								`UPDATE books SET title = '${title}', last_read = ${Date.now()}, finished_at = ${isFinished ? Date.now() : null}`,
							);
						if (hasTest)
							await db.execute(
								`INSERT INTO speed_tests (id, reading_wpm, passage_id, created_at, updated_at) VALUES ('t1', 300, 'p1', ${Date.now()}, ${Date.now()})`,
							);
					},
					{ title, isFinished, hasTest },
				);
				await page.addInitScript(() => {
					// The speed model comes last, so the loading card is on screen long enough to measure.
					const { postMessage } = Worker.prototype;
					Worker.prototype.postMessage = function (this: Worker, ...args: [unknown]) {
						const isModel = /from \W*speed_tests/i.test(JSON.stringify(args[0]) ?? "");
						setTimeout(() => postMessage.apply(this, args), isModel ? 500 : 0);
					} as Worker["postMessage"];
					const heights: string[] = [];
					Object.assign(window, { __previewHeights: heights });
					const read = () => {
						for (const id of ["reserved-card", "speed-preview"]) {
							const height = document
								.querySelector(`[data-testid=${id}]`)
								?.getBoundingClientRect().height;
							if (height && !heights.includes(`${id} ${height}`)) heights.push(`${id} ${height}`);
						}
						requestAnimationFrame(read);
					};
					read();
				});
				await page.goto("/tabs/settings/speed");
				const preview = page.getByTestId("speed-preview");
				if (title && !isFinished) await expect(preview).toContainText(title);
				if (hasTest) await expect(preview).toContainText("your speed test");
				const height = (await preview.boundingBox())?.height;
				await expect
					.poll(() =>
						page.evaluate(
							() => (window as unknown as { __previewHeights: string[] }).__previewHeights,
						),
					)
					.toEqual([`reserved-card ${height}`, `speed-preview ${height}`]);
				expect(
					await page
						.getByTestId("speed-test-button")
						.evaluate((el) => el.scrollWidth - el.clientWidth),
					"the button holds its label",
				).toBeLessThanOrEqual(0);
			});
		}
	});
}

const sidewaysScroll = (el: HTMLElement) => el.scrollWidth - el.clientWidth;

test.describe("rating, goal sheet and stats at 390 px, 200 % (LESE-444)", () => {
	test.use({ viewport: { width: 390, height: 844 } });
	test.beforeEach(async ({ page }) => {
		await emulateTextZoom(page, 2);
	});

	test("the rating at the end of a book fits and the reader scrolls only up and down", async ({
		page,
	}) => {
		await seedBigBook(page);
		await page.evaluate(() =>
			window.__lesefluss_e2e_db?.execute(
				"UPDATE books SET word_position = word_count - 1, first_sitting_at = 1, last_read = 1, rating = 9, updated_at = updated_at + 1",
			),
		);
		await page.reload();
		await openBookFromLibrary(page, BIG_BOOK_TITLE);
		await reader.expectLoaded(page);
		await reader.waitOpenSettled(page);
		const rating = page.getByTestId("book-end-rating");
		await rating.scrollIntoViewIfNeeded();
		await expect(rating.getByText("4.5", { exact: true })).toBeInViewport({ ratio: 1 });
		for (const star of await rating.getByRole("button", { name: /^Rate / }).all())
			await expect(star).toBeInViewport({ ratio: 1 });
		expect(await page.locator("lf-scroll, .lf-scroll").first().evaluate(sidewaysScroll)).toBe(0);
	});

	test("the reading-goal sheet scrolls only up and down and shows its whole title", async ({
		page,
	}) => {
		await seedBigBook(page);
		const id = await page.evaluate(async () => {
			const [book] = (await window.__lesefluss_e2e_db?.query("SELECT id FROM books")) ?? [];
			return String(book.id);
		});
		await page.goto(`/tabs/library/book/${id}`);
		await page.getByTestId("goal-entry").getByRole("button", { name: "Set goal" }).click();
		const sheet = page.getByRole("dialog");
		const title = sheet.getByRole("heading", { name: "Reading goal" });
		await expect(title).toBeVisible();
		expect(await title.evaluate(sidewaysScroll), "the title is whole").toBeLessThanOrEqual(0);
		const scroller = sheet.locator(".overflow-y-auto");
		for (const unit of ["% a day", "Min a day"]) {
			await sheet.getByRole("button", { name: unit, exact: true }).click();
			expect(await scroller.evaluate(sidewaysScroll), unit).toBeLessThanOrEqual(0);
			for (const card of await sheet.getByRole("button", { name: /Keep (daily|finish)/ }).all())
				expect(await card.evaluate(sidewaysScroll), `a value card, ${unit}`).toBeLessThanOrEqual(0);
		}
	});

	test("the week strip's days keep to their columns, session rows and Select are whole", async ({
		page,
	}) => {
		await seedBigBook(page);
		await addReadingHistory(page);
		const id = await page.evaluate(async () => {
			const [book] = (await window.__lesefluss_e2e_db?.query("SELECT id FROM books")) ?? [];
			return String(book.id);
		});
		await page.goto("/tabs/stats");
		const days = page.getByTestId("streak-week").locator("> div");
		await expect(days).toHaveCount(7);
		expect(
			await days.evaluateAll((cells) =>
				cells.map((cell) => (cell.lastElementChild?.clientWidth ?? 0) <= cell.clientWidth),
			),
			"a day's pill stays in its column",
		).toEqual(Array(7).fill(true));

		await page.goto(`/tabs/stats?tab=sessions&book=${encodeURIComponent(JSON.stringify(id))}`);
		const cutLines = () =>
			page
				.locator("li button span.block")
				.evaluateAll((lines) =>
					lines.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent),
				);
		await page.getByRole("button", { name: "Select", exact: true }).click();
		const count = page.getByText("0 selected", { exact: true });
		await expect(count).toBeVisible();
		expect(await count.evaluate(sidewaysScroll), "the count is whole").toBeLessThanOrEqual(0);
		expect(await cutLines(), "rows while selecting").toEqual([]);
		await page.getByRole("button", { name: "Done", exact: true }).click();
		await expect(page.getByRole("button", { name: "Session actions" }).first()).toBeVisible();
		expect(await cutLines(), "rows").toEqual([]);
	});
});

test.describe("stats Sessions at 320 px, 100 % (LESE-444)", () => {
	test.use({ viewport: { width: 320, height: 640 } });

	test("Select stays beside the filters, with a book chosen and without", async ({ page }) => {
		await seedBigBook(page);
		await addReadingHistory(page);
		const id = await page.evaluate(async () => {
			const [book] = (await window.__lesefluss_e2e_db?.query("SELECT id FROM books")) ?? [];
			return String(book.id);
		});
		for (const { search, name } of [
			{ search: "", name: "All books" },
			{ search: `&book=${encodeURIComponent(JSON.stringify(id))}`, name: BIG_BOOK_TITLE },
		]) {
			await page.goto(`/tabs/stats?tab=sessions${search}`);
			const chip = page.getByRole("button", { name, exact: true });
			const select = page.getByRole("button", { name: "Select", exact: true });
			await expect(select).toBeInViewport({ ratio: 1 });
			const [chipBox, selectBox] = [await chip.boundingBox(), await select.boundingBox()];
			if (!chipBox || !selectBox) throw new Error("no filter row");
			expect(selectBox.y, `${name}: one line`).toBeLessThan(chipBox.y + chipBox.height);
			expect(await chip.evaluate(sidewaysScroll), `${name}: the chip holds its arrow`).toBe(0);
			expect(
				await chip.locator("span").evaluate((el) => el.clientWidth),
				`${name}: some of the name shows`,
			).toBeGreaterThan(16);
		}
	});
});

for (const factor of [1, 1.3, 1.5, 2]) {
	for (const hasFinished of [false, true]) {
		test(`the stats totals keep their height as they load at ${factor * 100} %, ${hasFinished ? "with" : "without"} a finished book (LESE-444)`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 390, height: 844 });
			await emulateTextZoom(page, factor);
			await seedBigBook(page);
			await addReadingHistory(page);
			// 28 sessions of 95 minutes: "44h 20m", wider than half the card at 150 %.
			await page.evaluate(() =>
				window.__lesefluss_e2e_db?.execute("UPDATE reading_sessions SET duration_ms = 5700000"),
			);
			if (hasFinished)
				await page.evaluate(
					(at) =>
						window.__lesefluss_e2e_db?.execute(
							`UPDATE books SET finished_at = ${at}, updated_at = updated_at + 1`,
						),
					Date.now() - 60_000,
				);
			await page.addInitScript(() => {
				const { postMessage } = Worker.prototype;
				Worker.prototype.postMessage = function (this: Worker, ...args: [unknown]) {
					const isTotals = /sum\([^)]*words_read/i.test(JSON.stringify(args[0]) ?? "");
					setTimeout(() => postMessage.apply(this, args), isTotals ? 500 : 0);
				} as Worker["postMessage"];
				const heights: Record<string, number[]> = { loading: [], loaded: [] };
				Object.assign(window, { __totalsHeights: heights });
				const read = () => {
					const card = document.querySelector("[data-testid=stats-totals] .grid");
					if (card) {
						const state = card.querySelector("[aria-label=Loading]") ? "loading" : "loaded";
						heights[state].push(card.getBoundingClientRect().height);
					}
					requestAnimationFrame(read);
				};
				read();
			});
			await page.goto("/tabs/stats");
			const card = page.getByTestId("stats-totals").locator(".grid");
			const readHeights = () =>
				page.evaluate(
					() =>
						(window as unknown as { __totalsHeights: Record<"loading" | "loaded", number[]> })
							.__totalsHeights,
				);
			await expect.poll(async () => (await readHeights()).loaded.length).toBeGreaterThan(20);
			await expect(card).toContainText("44h 20m");
			const heights = await readHeights();
			expect(heights.loading.length, "the loading card was on screen").toBeGreaterThan(0);
			const all = [...heights.loading, ...heights.loaded];
			expect(Math.max(...all) - Math.min(...all), "height change in px").toBeLessThan(0.5);
			const finished = card.getByText("Finished", { exact: true });
			if (hasFinished) await expect(finished).toBeVisible();
			else if (factor === 1) await expect(finished).toBeHidden();
		});
	}
}
