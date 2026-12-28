import { expect, type Locator, type Page, test } from "@playwright/test";
import { PLAIN_BOOK_TITLE, plainBookFixture } from "./helpers/plain-book";
import { openBookFromLibrary, resetStorage, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

const LONG_NAME = "A long evening by the window with rain";

const mixer = (page: Page) => page.locator("[data-mixer]");
const sound = (page: Page, id: string) => mixer(page).locator(`[data-sound="${id}"]`);
const isOn = (chip: Locator) => chip.getAttribute("aria-pressed");

async function openInReader(page: Page) {
	await page.addInitScript(() => {
		(window as { __lesefluss_e2e_fakeAmbience?: boolean }).__lesefluss_e2e_fakeAmbience = true;
	});
	await seedFixture(page, plainBookFixture(), "plain.epub");
	await openBookFromLibrary(page, PLAIN_BOOK_TITLE);
	await reader.expectLoaded(page);
	await openMixer(page);
}

async function openMixer(page: Page) {
	await page.getByRole("button", { name: "More actions" }).click();
	await page
		.getByRole("menuitem", { name: "Ambient sound", exact: true })
		.or(page.getByRole("dialog").getByRole("button", { name: "Ambient sound", exact: true }))
		.click();
	await settled(page);
}

async function openInSettings(page: Page) {
	await resetStorage(page);
	await page.goto("/tabs/settings/ambient-sound");
	await settled(page);
}

/** The sheet has slid in and the mixer takes taps. */
async function settled(page: Page) {
	await expect(sound(page, "rain")).toBeEnabled();
	let before = -1;
	await expect
		.poll(async () => {
			const y = (await mixer(page).boundingBox())?.y ?? -1;
			const isStill = y === before;
			before = y;
			return isStill;
		})
		.toBe(true);
}

async function saveMix(page: Page, name: string) {
	await page.getByRole("button", { name: "Save mix" }).click();
	await page.getByRole("textbox", { name: "Mix name" }).fill(name);
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect(mixer(page).getByRole("button", { name: `More for ${name}` })).toBeAttached();
	await expect(page.getByRole("textbox", { name: "Mix name" })).toHaveCount(0);
}

/** How far each box around the mixer, the page included, scrolls sideways. */
const sideways = (page: Page) =>
	mixer(page).evaluate((el) => {
		const room = [];
		for (let at: Element | null = el; at; at = at.parentElement) {
			room.push(at.scrollWidth - at.clientWidth);
		}
		return Math.max(...room);
	});

/** Whether a click on the chip's middle reaches it: a bar or the window's edge may be in the way. */
const isInReach = (chip: Locator) =>
	chip.evaluate((el) => {
		const { x, y, width, height } = el.getBoundingClientRect();
		return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
	});

/** Clicks one point twice: the first turns the chip there on or off, the second undoes it. */
async function clickTwice(page: Page, id: string) {
	const chip = sound(page, id);
	if (!(await isInReach(chip))) await chip.evaluate((el) => el.scrollIntoView({ block: "center" }));
	const box = await chip.boundingBox();
	if (!box) throw new Error(`no chip ${id}`);
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
	const before = await isOn(chip);
	const others = () =>
		mixer(page)
			.locator(`[data-sound][aria-pressed=true]:not([data-sound="${id}"])`)
			.evaluateAll((chips) => chips.map((c) => c.getAttribute("data-sound")));
	const rest = await others();
	for (const wanted of [before === "true" ? "false" : "true", before]) {
		await page.mouse.click(x, y);
		await expect.poll(() => isOn(chip), `${id} after a click on its spot`).toBe(wanted);
		expect(await others()).toEqual(rest);
		const y2 = (await chip.boundingBox())?.y ?? 0;
		expect(Math.abs(y2 - box.y), `${id} stays in place`).toBeLessThanOrEqual(1);
	}
}

const scrollMixer = (page: Page, to: "start" | "end") =>
	mixer(page).evaluate((el, to) => el.scrollIntoView({ block: to }), to);

const START = { name: "Start ambient sound" };
const STOP = { name: "Stop ambient sound" };

const PLACES = [
	["the reader", openInReader],
	["Settings", openInSettings],
] as const;

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	for (const [place, open] of PLACES) {
		test(`saved mixes scroll in their own row in ${place}, never the mixer`, async ({ page }) => {
			await open(page);
			// A coarse pointer's base styles position every button; the row must clip without them.
			const menu = "button[aria-haspopup=menu]";
			await page.addStyleTag({
				content: `@layer base { ${menu} { position: static } ${menu}::before { content: none } }`,
			});
			await sound(page, "rain").click();
			await sound(page, "wind").click();
			await saveMix(page, LONG_NAME);
			expect(await sideways(page)).toBeLessThanOrEqual(0);
			for (let n = 2; n <= 8; n++) await saveMix(page, `${LONG_NAME} ${n}`);
			expect(await sideways(page)).toBeLessThanOrEqual(0);
			const row = mixer(page).getByRole("button", { name: "Rainy café" }).locator("..");
			expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
			const names = () => row.locator("button[aria-pressed]").allTextContents();
			expect((await names()).slice(0, 2)).toEqual([`${LONG_NAME} 8`, `${LONG_NAME} 7`]);
			expect((await names()).at(8)).toBe("Rainy café");
		});
	}

	test("reopened, the row of mixes starts at its left", async ({ page }) => {
		await openInReader(page);
		const row = mixer(page).getByRole("button", { name: "Rainy café" }).locator("..");
		const scrolled = () => row.evaluate((el) => el.scrollLeft);
		await row.evaluate((el) => {
			el.scrollLeft = 80;
		});
		expect(await scrolled()).toBeGreaterThan(0);
		await page.keyboard.press("Escape");
		await expect(mixer(page)).toHaveCount(0);
		await openMixer(page);
		expect(await scrolled()).toBe(0);
	});
});

test("starts with the first sound, stops and starts with one tap, and stays stopped after a reload", async ({
	page,
}) => {
	await openInSettings(page);
	await page.getByRole("button", START).click();
	await expect(mixer(page).getByRole("status")).toHaveText("Pick a mix or a sound to start.");
	await sound(page, "rain").click();
	await page.getByRole("button", STOP).click();
	await expect(page.getByRole("button", START)).toBeVisible();
	await page.reload();
	await settled(page);
	expect(await isOn(sound(page, "rain"))).toBe("true");
	await page.getByRole("button", START).click();
	await page.getByRole("button", STOP).waitFor();
	await page.reload();
	await page.getByRole("button", STOP).waitFor();
});

for (const [size, use] of [
	["a phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
	["a laptop", { viewport: { width: 1280, height: 800 } }],
	["a tall window", { viewport: { width: 2560, height: 1440 } }],
] as const) {
	test.describe(`on ${size}`, () => {
		test.use(use);
		for (const [place, open] of PLACES) {
			test(`a second tap on a chip's spot undoes the first in ${place}`, async ({ page }) => {
				await open(page);
				await sound(page, "rain").click();
				await sound(page, "wind").click();
				for (const edge of ["start", "end"] as const) {
					for (const id of ["birds", "rain", "underwater"]) {
						await scrollMixer(page, edge);
						await clickTwice(page, id);
					}
				}
				// At its fifth recording the note comes up over the chips at the bottom.
				await sound(page, "thunder").click();
				await sound(page, "fire").click();
				await sound(page, "cafe").evaluate((el) => el.scrollIntoView({ block: "end" }));
				await clickTwice(page, "cafe");
				await clickTwice(page, "brown-noise");
			});
		}
	});
}
