import { expect, type Locator, type Page, test } from "@playwright/test";
import { MARGIN_SECONDS } from "../src/services/ambience/piece-player";
import type { E2EAmbienceDriver } from "../src/test-hooks/ambience";
import {
	goOffline,
	PIANO,
	SHIPPED,
	serveShippedPieces,
	stubPiano,
	switchPianoOff,
} from "./helpers/piano";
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
	await openWithEngine(page);
}

/** The reader's mixer over the real audio engine. */
async function openWithEngine(page: Page) {
	await seedFixture(page, plainBookFixture(), "plain.epub");
	await openBookFromLibrary(page, PLAIN_BOOK_TITLE);
	await reader.expectLoaded(page);
	await openMixer(page);
}

async function openMixer(page: Page) {
	await reader.openAmbience(page);
	await settled(page);
}

async function openInSettings(page: Page) {
	await page.addInitScript(() => {
		(window as { __lesefluss_e2e_fakeAmbience?: boolean }).__lesefluss_e2e_fakeAmbience = true;
	});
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

const status = (page: Page) => page.locator("[data-mixer-status]");

const PLACES = [
	["the reader", openInReader],
	["Settings", openInSettings],
] as const;

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	test("Settings keeps Stop in sight and the last sound clear of the Undo toast", async ({
		page,
	}) => {
		await switchPianoOff(page);
		await openInSettings(page);
		await sound(page, "rain").click();
		await page.getByRole("button", { name: "Campfire" }).click();
		const toast = page.locator("[data-sonner-toast]");
		await expect(toast).toContainText("Your unsaved mix was replaced");
		const last = page.locator("[data-sound]").last();
		await last.evaluate((el) => {
			for (let at = el.parentElement; at; at = at.parentElement) at.scrollTop = at.scrollHeight;
		});
		await expect(page.getByRole("button", STOP)).toBeInViewport({ ratio: 1 });
		await expect
			.poll(async () => {
				const [chip, bar] = [await last.boundingBox(), await toast.boundingBox()];
				return chip && bar ? chip.y + chip.height <= bar.y : null;
			})
			.toBe(true);
	});

	test("a finger has 44 px for Try again, clear of the volume slider's own", async ({ page }) => {
		await switchPianoOff(page);
		await openInReader(page);
		await sound(page, "rain").click();
		await page.evaluate(() =>
			(window as FakeWindow).__lesefluss_e2e_ambience?.setStatuses({ rain: "failed" }),
		);
		const room = await page.getByRole("button", { name: "Try again" }).evaluate((el) => {
			const { x, y, width } = el.getBoundingClientRect();
			const at = Array.from({ length: 100 }, (_, i) => y - 50 + i);
			return at.filter((py) => el.contains(document.elementFromPoint(x + width / 2, py))).length;
		});
		expect(room).toBeGreaterThanOrEqual(44);
	});

	for (const [place, open] of PLACES) {
		test(`saved mixes scroll in their own row in ${place}, never the mixer`, async ({ page }) => {
			await stubPiano(page);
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

	test("starting and stopping sound moves no text and no reading position (LESE-440.4)", async ({
		page,
	}) => {
		await openInReader(page);
		await page.keyboard.press("Escape");
		await expect(mixer(page)).toHaveCount(0);
		const text = page.getByTestId("reader-text");
		const lines = () =>
			text.evaluate((el) => {
				const { x, y, width, height } = el.getBoundingClientRect();
				const room = el.closest(".reader-nav-room") ?? document.querySelector(".reader-nav-room");
				return {
					box: [x, y, width, height],
					scroll: [...document.querySelectorAll("*")]
						.map((node) => node.scrollTop)
						.filter((top) => top > 0),
					room: room && getComputedStyle(room).paddingBottom,
				};
			});
		await reader.wheel(page, 900);
		await reader.waitPastJumpGuard(page);
		const saves = () => page.evaluate(() => window.__lesefluss_e2e_saveRequests ?? 0);
		const before = await lines();
		const savedBefore = await saves();
		expect(before.scroll.length).toBeGreaterThan(0);
		await expect(reader.ambienceIcon(page)).toHaveCount(0);

		await openMixer(page);
		await sound(page, "rain").click();
		await page.keyboard.press("Escape");
		await expect(mixer(page)).toHaveCount(0);
		await expect(reader.ambienceIcon(page)).toHaveAccessibleName("Ambient sound, on: Rain");
		await expect(page.locator(".reader-ambience-room")).toHaveCount(0);
		expect(await lines()).toEqual(before);

		await reader.ambienceIcon(page).tap();
		await page.getByRole("button", STOP).click();
		await page.keyboard.press("Escape");
		await expect(mixer(page)).toHaveCount(0);
		await expect(reader.ambienceIcon(page)).toHaveCount(0);
		expect(await lines()).toEqual(before);
		expect(await saves()).toBe(savedBefore);
	});

	test("reopened, the row of mixes starts at its left", async ({ page }) => {
		await stubPiano(page);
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

test("starts with the first sound, stops and starts with one tap, and is silent after a reload", async ({
	page,
}) => {
	await stubPiano(page);
	await openInSettings(page);
	await expect(line(page).getByRole("button", DOWNLOAD)).toBeEnabled();
	await page.getByRole("button", START).click();
	await expect(
		mixer(page).getByRole("status").filter({ hasText: "Pick a mix or a sound to start." }),
	).toBeVisible();
	await sound(page, "rain").click();
	await page.getByRole("button", STOP).click();
	await expect(page.getByRole("button", START)).toBeVisible();
	await page.reload();
	await settled(page);
	expect(await isOn(sound(page, "rain"))).toBe("true");
	await page.getByRole("button", START).click();
	await page.getByRole("button", STOP).waitFor();
	await page.reload();
	await settled(page);
	await expect(page.getByRole("button", START)).toBeVisible();
	await expect(status(page)).toHaveText("Starts with your next book");
});

test("Settings plays a mix from a tap and stops when the page is left", async ({ page }) => {
	await switchPianoOff(page);
	await openInSettings(page);
	const top = async () => (await mixer(page).boundingBox())?.y;
	const before = await top();
	await expect(status(page)).toHaveText("Stopped");
	await sound(page, "rain").click();
	await expect(status(page)).toHaveText("Playing here, then with your next book");
	expect(await inPlan(page)).toEqual(["rain"]);
	expect(await top()).toBe(before);
	await page.getByRole("button", { name: "Back" }).first().click();
	await expect(mixer(page)).toHaveCount(0);
	await expect.poll(() => inPlan(page)).toEqual([]);
});

test("the mixer says why a started mix is silent, in one line that moves nothing", async ({
	page,
}) => {
	await switchPianoOff(page);
	await openInReader(page);
	await sound(page, "rain").click();
	await expect(status(page)).toHaveText("Playing");
	const top = async () => (await mixer(page).boundingBox())?.y;
	const before = await top();
	const drive = (name: "setWaitingForTap" | "setStatuses", value: unknown) =>
		page.evaluate(
			([name, value]) => {
				const driver = (window as FakeWindow).__lesefluss_e2e_ambience;
				(driver?.[name as "setStatuses"] as (value: unknown) => void)(value);
			},
			[name, value] as const,
		);
	const onHeader = page.getByRole("button", { name: /^Ambient sound, on/ });
	await drive("setWaitingForTap", true);
	await expect(status(page)).toHaveText("Silent until you tap anywhere");
	await expect(onHeader).toHaveCount(0);
	await expect(
		page.locator('header button[aria-label="Ambient sound: Rain. Silent until you tap anywhere"]'),
	).toHaveCount(1);
	expect(await top()).toBe(before);
	await drive("setWaitingForTap", false);
	await drive("setStatuses", { rain: "needs-connection" });
	await expect(status(page)).toHaveText("Silent: needs a connection");
	expect(await top()).toBe(before);
	await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
	await drive("setStatuses", {});
	await expect(status(page)).toHaveText("Playing");
	await mixer(page).getByRole("slider", { name: "Volume", exact: true }).press("Home");
	await expect(status(page)).toHaveText("Silent: the volume is at 0");
	expect(await top()).toBe(before);
});

test("in fullscreen without the header a cue says sound is on (LESE-440.4)", async ({ page }) => {
	await openInReader(page);
	await sound(page, "rain").click();
	await page.keyboard.press("Escape");
	await expect(mixer(page)).toHaveCount(0);
	const cue = page.getByRole("button", { name: "Ambient sound is on. Open mixer: Rain" });
	await expect(cue).toHaveCount(0);
	await page.keyboard.press("f");
	await expect(page.getByTestId("fullscreen-header")).not.toBeInViewport();
	await expect(cue).toBeVisible();
	await cue.click();
	await expect(mixer(page)).toBeVisible();
	await page.getByRole("button", STOP).click();
	await expect(cue).toHaveCount(0);
});

test("on e-ink the header icon is outlined while sound is heard", async ({ page }) => {
	await openInReader(page);
	await page.evaluate(() => document.documentElement.classList.add("eink"));
	const icon = page.locator('header [data-reader-action="ambience"]');
	await expect(icon).toHaveCSS("outline-style", "none");
	await sound(page, "rain").click();
	await expect(icon).toHaveCSS("outline-style", "solid");
	await page.getByRole("button", STOP).click();
	await expect(icon).toHaveCSS("outline-style", "none");
});

test("with the start switch off a book opens silent, and Start plays the kept mix", async ({
	page,
}) => {
	await switchPianoOff(page);
	await openInReader(page);
	await sound(page, "rain").click();
	await expect.poll(() => inPlan(page)).toEqual(["rain"]);
	const book = page.url();
	await page.goto("/tabs/settings/ambient-sound");
	await settled(page);
	const autoStart = page.getByRole("switch", { name: /Start when I open a book/ });
	await expect(autoStart).toBeChecked();
	await autoStart.click();
	await expect(autoStart).not.toBeChecked();
	await expect(status(page)).toHaveText("Stopped");

	await page.goto(book);
	await reader.expectLoaded(page);
	await openMixer(page);
	await expect(status(page)).toHaveText("Stopped");
	expect(await isOn(sound(page, "rain"))).toBe("true");
	expect(await inPlan(page)).toEqual([]);
	await page.getByRole("button", START).click();
	await expect.poll(() => inPlan(page)).toEqual(["rain"]);
});

test("a saved mix takes the current sounds, and an unsaved mix replaced by one comes back", async ({
	page,
}) => {
	await switchPianoOff(page);
	await openInReader(page);
	await sound(page, "rain").click();
	await saveMix(page, "Mine");
	const mine = mixer(page).getByRole("button", { name: "Mine", exact: true });
	await sound(page, "fire").click();
	await expect(mine).toHaveAttribute("aria-pressed", "false");
	await mixer(page).getByRole("button", { name: "More for Mine" }).click();
	await page.getByText("Update with current sounds").click();
	await expect(mine).toHaveAttribute("aria-pressed", "true");

	await sound(page, "wind").click();
	await mine.click();
	await expect.poll(async () => (await inPlan(page)).sort()).toEqual(["fire", "rain"]);
	const replaced = page.getByText("Your unsaved mix was replaced").locator("xpath=ancestor::li");
	await replaced.getByRole("button", { name: "Undo" }).click();
	await expect.poll(async () => (await inPlan(page)).sort()).toEqual(["fire", "rain", "wind"]);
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
				await stubPiano(page);
				await open(page);
				await expect(line(page).getByRole("button", DOWNLOAD)).toBeEnabled();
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

const music = (page: Page) => mixer(page).getByRole("region", { name: "Music" });
const line = (page: Page) => page.locator("[data-music]");
const DOWNLOAD = { name: "Download piano pieces, 9 MB" };
const RETRY = { name: "Try the piano download again" };
const CANCEL = { name: "Cancel the piano download" };
const SKIP = { name: "Skip this piece" };
const rowOf = (page: Page, name: string) =>
	mixer(page).getByRole("listitem").filter({ hasText: name });

type FakeWindow = { __lesefluss_e2e_ambience?: E2EAmbienceDriver };
const inPlan = (page: Page) =>
	page.evaluate(() => {
		const plan = (window as FakeWindow).__lesefluss_e2e_ambience?.plan();
		return plan?.mode === "playing" ? plan.layers.map(({ id }) => id) : [];
	});
const playPiece = (page: Page, i: number) =>
	page.evaluate((piece) => {
		(window as FakeWindow).__lesefluss_e2e_ambience?.setPiano({ piece });
	}, PIANO[i]);
const skips = (page: Page) =>
	page.evaluate(() => (window as FakeWindow).__lesefluss_e2e_ambience?.skips());

test.describe("the piano pieces", () => {
	for (const [size, viewport] of [
		["phone", { width: 390, height: 844 }],
		["laptop", { width: 1280, height: 800 }],
	] as const) {
		test(`download, cancel, fail, play and skip in a group of one height on a ${size}`, async ({
			page,
		}) => {
			await page.setViewportSize(viewport);
			const catalog = await stubPiano(page);
			catalog.set({ pieces: ["hold", "hold", "hold"] });
			await openInReader(page);
			const place = async () => {
				const [group, nature] = await Promise.all([
					music(page).boundingBox(),
					mixer(page).getByRole("region", { name: "Nature" }).boundingBox(),
				]);
				return { height: group?.height, y: group?.y, nature: nature?.y };
			};
			await expect(line(page)).toHaveText(/Piano3 calm pieces/);
			expect(catalog.requests).toEqual([]);
			const before = await place();
			expect(before.height).toBe(76);

			await music(page).getByRole("button", DOWNLOAD).click();
			await expect(line(page).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
			await expect(music(page)).toContainText("0 B of 9 MB");
			await expect(rowOf(page, "Piano")).toHaveCount(0);
			await expect.poll(place).toEqual(before);

			// The first piece plays while the others load.
			catalog.set({ pieces: ["serve", "hold", "hold"] });
			await expect(music(page)).toContainText("3 of 9 MB");
			await expect.poll(() => inPlan(page)).toEqual(["piano"]);
			await expect(page.getByRole("button", STOP)).toBeVisible();
			await playPiece(page, 0);
			await expect(line(page)).toContainText("Bach: Prelude in C major");
			await expect(line(page).getByRole("button", SKIP)).toBeDisabled();
			await expect.poll(place).toEqual(before);

			await music(page).getByRole("button", CANCEL).click();
			const rest = music(page).getByRole("button", { name: "Download the rest · 6 MB" });
			await expect(rest).toBeVisible();
			await expect(rowOf(page, "Piano")).not.toContainText(/Downloading|device/);
			await expect.poll(place).toEqual(before);

			catalog.set({ pieces: ["serve", "serve", "missing"] });
			await rest.click();
			await expect(line(page)).toContainText("Couldn't download");
			await expect(
				music(page).getByRole("button", { name: /Download the rest · 3 MB/ }),
			).toBeVisible();
			await expect.poll(place).toEqual(before);

			catalog.set({ pieces: ["serve", "serve", "serve"] });
			await music(page)
				.getByRole("button", { name: /Download the rest/ })
				.click();
			await expect(music(page).getByRole("button", { name: /Download|again/ })).toHaveCount(0);
			await playPiece(page, 2);
			await expect(line(page)).toContainText("Satie: Gymnopédie No. 1");
			await line(page).getByRole("button", SKIP).click();
			expect(await skips(page)).toBe(1);
			await expect.poll(place).toEqual(before);

			await sound(page, "piano").click();
			await expect(line(page)).toContainText("3 calm pieces");
			await expect(line(page).getByRole("button", SKIP)).toHaveCount(0);
			await expect(music(page).getByRole("status")).toHaveText("Piano pieces are on this device");
		});
	}

	test("the group has its height while the catalog is asked and after a failed first try", async ({
		page,
	}) => {
		const catalog = await stubPiano(page);
		catalog.set({ index: "hold", pieces: ["unreachable", "unreachable", "unreachable"] });
		await openInSettings(page);
		await expect(line(page).getByRole("button", DOWNLOAD)).toBeDisabled();
		const height = async () => (await music(page).boundingBox())?.height;
		expect(await height()).toBe(76);
		catalog.set({ index: "serve" });
		await line(page).getByRole("button", DOWNLOAD).click();
		await expect(line(page).getByRole("button", RETRY)).toBeVisible();
		expect(await height()).toBe(76);
	});

	for (const [how, index, reason] of [
		["the device offline", "unreachable", "Needs a connection"],
		["the catalog unreachable", "unreachable", "Not available right now"],
		["the catalog empty", "missing", "Not available right now"],
	] as const) {
		test(`the first open keeps the group and its height with ${how}, and Download asks again`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 360, height: 800 });
			const catalog = await stubPiano(page);
			catalog.set({ index: "hold" });
			await openInSettings(page);
			const place = async () => [
				await music(page).boundingBox(),
				await mixer(page).getByRole("region", { name: "Nature" }).boundingBox(),
			];
			await expect(line(page).getByRole("button", DOWNLOAD)).toBeDisabled();
			const before = await place();
			expect(before[0]?.height).toBe(76);
			if (how === "the device offline") await goOffline(page);
			catalog.set({ index });
			await expect(line(page)).toContainText(reason);
			const cutOff = await line(page)
				.getByText(reason)
				.evaluate((el) => el.scrollWidth - el.clientWidth);
			expect(cutOff).toBe(0);
			expect(await place()).toEqual(before);
			await expect(page.getByRole("button", { name: /Remove piano/ })).toHaveCount(0);
			catalog.set({ index: "serve" });
			await line(page).getByRole("button", DOWNLOAD).click();
			await expect(sound(page, "piano")).toBeVisible();
			expect(await place()).toMatchObject([{ height: 76 }, { height: before[1]?.height }]);
		});
	}

	test("Skip rests while the sitting is paused", async ({ page }) => {
		await stubPiano(page);
		await openInReader(page);
		await line(page).getByRole("button", DOWNLOAD).click();
		await expect(music(page).getByRole("button", { name: /Download|Cancel/ })).toHaveCount(0);
		await playPiece(page, 0);
		await expect(line(page).getByRole("button", SKIP)).toBeEnabled();
		await page.keyboard.press("Escape");
		await expect(mixer(page)).toHaveCount(0);
		await page.keyboard.press("p");
		await expect(page.getByTestId("session-pause-overlay")).toBeVisible();
		await expect.poll(() => inPlan(page)).toEqual([]);
		await page.keyboard.press("Control+k");
		await page.keyboard.type("piano");
		await page.getByRole("option", { name: /Open ambient sound mixer/ }).click();
		await settled(page);
		await expect(line(page).getByRole("button", SKIP)).toBeDisabled();
	});

	test("a failed download says why and leaves the mix as it was, the next one brings the piano", async ({
		page,
	}) => {
		const catalog = await stubPiano(page);
		catalog.set({ pieces: ["unreachable", "unreachable", "unreachable"] });
		await openInReader(page);
		await sound(page, "rain").click();
		await music(page).getByRole("button", DOWNLOAD).click();
		await expect(line(page)).toContainText("PianoNot available right now");
		await expect(rowOf(page, "Piano")).toHaveCount(0);
		await expect(mixer(page)).toContainText("1 of 5");
		await expect(mixer(page)).not.toContainText("+ piano");
		await expect(music(page).getByRole("status")).toHaveText(
			"Piano pieces: not available right now",
		);
		expect(await inPlan(page)).toEqual(["rain"]);

		await goOffline(page);
		await line(page).getByRole("button", RETRY).click();
		await expect(line(page)).toContainText("PianoNeeds a connection");

		catalog.set({ pieces: ["serve", "serve", "serve"] });
		await line(page).getByRole("button", RETRY).click();
		await expect(sound(page, "piano")).toBeVisible();
		await expect.poll(async () => (await inPlan(page)).sort()).toEqual(["piano", "rain"]);
		await mixer(page).getByRole("button", { name: "Turn off Piano" }).click();
		await expect.poll(() => inPlan(page)).toEqual(["rain"]);
	});

	test("the keyboard stays in the group, and only the start and the end are spoken", async ({
		page,
	}) => {
		const catalog = await stubPiano(page);
		catalog.set({ pieces: ["hold", "hold", "hold"] });
		await openInReader(page);
		const spoken = music(page).getByRole("status");
		await line(page).getByRole("button", DOWNLOAD).focus();
		await page.keyboard.press("Enter");
		await expect(music(page).getByRole("button", CANCEL)).toBeFocused();
		await expect(spoken).toHaveText("Downloading piano pieces");
		await page.keyboard.press("Enter");
		await expect(line(page).getByRole("button", DOWNLOAD)).toBeFocused();
		await expect(spoken).toHaveText("");

		catalog.set({ pieces: ["serve", "hold", "hold"] });
		await page.keyboard.press("Enter");
		await expect(music(page)).toContainText("3 of 9 MB");
		await expect(spoken).toHaveText("Downloading piano pieces");
		catalog.set({ pieces: ["serve", "serve", "serve"] });
		await expect(spoken).toHaveText("Piano pieces are on this device");
		await expect(sound(page, "piano")).toBeFocused();
		await expect(sound(page, "piano")).toHaveAccessibleName("Piano");
		expect(await isOn(sound(page, "piano"))).toBe("true");
	});

	test("left while it loads, the download goes on and a toast says how it ended", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		const catalog = await stubPiano(page);
		catalog.set({ pieces: ["serve", "hold", "hold"] });
		await openInReader(page);
		await line(page).getByRole("button", DOWNLOAD).click();
		await expect(music(page)).toContainText("3 of 9 MB");
		await playPiece(page, 0);
		await page.keyboard.press("Escape");
		await expect(mixer(page)).toHaveCount(0);
		await expect(reader.ambienceIcon(page)).toHaveAccessibleName("Ambient sound, on: Piano");
		catalog.set({ pieces: ["serve", "missing", "serve"] });
		const failure = page.getByText("Piano pieces: couldn't download");
		await expect(failure).toBeVisible();

		await openMixer(page);
		catalog.set({ pieces: ["serve", "hold", "serve"] });
		await music(page).getByRole("button", { name: "Download the rest · 3 MB" }).click();
		await page.keyboard.press("Escape");
		await expect(mixer(page)).toHaveCount(0);
		catalog.set({ pieces: ["serve", "serve", "serve"] });
		await expect(page.getByText("Piano pieces are on this device")).toBeVisible();
	});

	test("an open mixer tells the end itself, without a toast", async ({ page }) => {
		await stubPiano(page);
		await openInSettings(page);
		await line(page).getByRole("button", DOWNLOAD).click();
		await expect(sound(page, "piano")).toBeVisible();
		await expect(music(page).getByRole("status")).toHaveText("Piano pieces are on this device");
		// A toast would be up by now and still for two seconds; a retrying check would outwait it.
		await page.waitForTimeout(500);
		expect(await page.getByText("Piano pieces are on this device").count()).toBe(1);
	});

	for (const [how, turnOff] of [
		["Stop", STOP],
		["X", { name: "Turn off Piano" }],
	] as const) {
		test(`after ${how} during the download the piano stays silent when the rest is there`, async ({
			page,
		}) => {
			const catalog = await stubPiano(page);
			catalog.set({ pieces: ["serve", "hold", "hold"] });
			await openInReader(page);
			await line(page).getByRole("button", DOWNLOAD).click();
			await expect.poll(() => inPlan(page)).toEqual(["piano"]);
			await page.getByRole("button", turnOff).click();
			await expect(page.getByRole("button", START)).toBeVisible();
			catalog.set({ pieces: ["serve", "serve", "serve"] });
			await expect(music(page).getByRole("status")).toHaveText("Piano pieces are on this device");
			await page.waitForTimeout(300);
			expect(await inPlan(page)).toEqual([]);
			await expect(page.getByRole("button", START)).toBeVisible();
		});
	}

	test("only Settings removes them, and the mix keeps its piano", async ({ page }) => {
		await stubPiano(page);
		await openInSettings(page);
		const remove = page.getByRole("button", { name: "Remove piano pieces · 9 MB" });
		await expect(remove).toHaveCount(0);
		await line(page).getByRole("button", DOWNLOAD).click();
		await sound(page, "rain").click();
		await expect(remove).toBeVisible();
		await remove.focus();
		await page.keyboard.press("Enter");
		await expect(remove).toHaveCount(0);
		await expect(line(page).getByRole("button", DOWNLOAD)).toBeFocused();
		await expect(music(page).getByRole("status")).toHaveText("Piano pieces are not on this device");
		await expect(rowOf(page, "Piano")).toContainText("Not on this device");
		await page.reload();
		await settled(page);
		await expect(rowOf(page, "Piano")).toContainText("Not on this device");
		await expect(line(page).getByRole("button", DOWNLOAD)).toBeEnabled();
	});

	test("the reader's mixer has no way to remove them", async ({ page }) => {
		await stubPiano(page);
		await openInReader(page);
		await line(page).getByRole("button", DOWNLOAD).click();
		await expect(sound(page, "piano")).toBeVisible();
		await expect(page.getByRole("button", { name: /Remove piano/ })).toHaveCount(0);
	});

	test("a starter mix keeps the piano, a saved mix brings back what was saved", async ({
		page,
	}) => {
		await stubPiano(page);
		await openInReader(page);
		await line(page).getByRole("button", DOWNLOAD).click();
		await expect(sound(page, "piano")).toBeVisible();
		const cafe = mixer(page).getByRole("button", { name: "Rainy café", exact: true });
		await cafe.click();
		expect(await isOn(cafe)).toBe("false");
		await expect.poll(async () => (await inPlan(page)).sort()).toEqual(["cafe", "piano", "rain"]);
		await saveMix(page, "With piano");
		const saved = mixer(page).getByRole("button", { name: "With piano", exact: true });
		await sound(page, "piano").click();
		await expect.poll(() => isOn(saved)).toBe("false");
		expect(await isOn(cafe)).toBe("true");
		await saveMix(page, "Without");
		await saved.click();
		expect(await isOn(sound(page, "piano"))).toBe("true");
		await mixer(page).getByRole("button", { name: "Without", exact: true }).click();
		expect(await isOn(sound(page, "piano"))).toBe("false");
	});

	test("beside five recordings the piano still goes in", async ({ page }) => {
		await stubPiano(page);
		await openInReader(page);
		for (const id of ["rain", "wind", "birds", "thunder", "fire"]) await sound(page, id).click();
		await line(page).getByRole("button", DOWNLOAD).click();
		await expect(mixer(page)).toContainText("5 of 5 + piano");
		await sound(page, "pink-noise").click();
		await expect(mixer(page)).toContainText("5 of 5 + noise + piano");
		await expect(mixer(page)).toContainText(
			"Your mix is full. Turn one off to add another; noise and piano can always be added.",
		);
	});

	test("the buttons of the line take a finger", async ({ browser }) => {
		const context = await browser.newContext({
			viewport: { width: 390, height: 844 },
			hasTouch: true,
			isMobile: true,
		});
		const page = await context.newPage();
		const catalog = await stubPiano(page);
		catalog.set({ pieces: ["serve", "hold", "hold"] });
		await openInReader(page);
		/** Above and below the middle, 21 px away, the button still takes the tap. */
		const takesFinger = async (button: Locator) => {
			await button.scrollIntoViewIfNeeded();
			return button.evaluate((el) => {
				const { x, y, width, height } = el.getBoundingClientRect();
				return [-21, 21].map((by) =>
					el.contains(document.elementFromPoint(x + width / 2, y + height / 2 + by)),
				);
			});
		};
		const download = line(page).getByRole("button", DOWNLOAD);
		expect(await takesFinger(download)).toEqual([true, true]);
		await download.tap();
		await expect(music(page)).toContainText("3 of 9 MB");
		await playPiece(page, 0);
		expect(await takesFinger(music(page).getByRole("button", CANCEL))).toEqual([true, true]);
		expect(await takesFinger(page.getByRole("button", { name: "Turn off Piano" }))).toEqual([
			true,
			true,
		]);
		expect((await sound(page, "piano").boundingBox())?.height).toBeGreaterThanOrEqual(44);
		catalog.set({ pieces: ["serve", "serve", "serve"] });
		await expect(line(page).getByRole("button", SKIP)).toBeEnabled();
		expect(await takesFinger(line(page).getByRole("button", SKIP))).toEqual([true, true]);
		await context.close();
	});

	test("a mix with piano says so where the catalog has none, and its other sounds play", async ({
		page,
	}) => {
		const catalog = await stubPiano(page);
		await openInSettings(page);
		await line(page).getByRole("button", DOWNLOAD).click();
		await sound(page, "rain").click();
		await page.getByRole("button", { name: "Remove piano pieces · 9 MB" }).click();
		await expect(rowOf(page, "Piano")).toContainText("Not on this device");
		catalog.set({ index: "missing" });
		await page.reload();
		await settled(page);
		await expect(line(page)).toContainText("Not available right now");
		await expect(rowOf(page, "Piano")).toContainText("Not on this device");
		await expect(sound(page, "rain")).toHaveAttribute("aria-pressed", "true");
		await page.getByRole("button", START).click();
		await expect.poll(() => inPlan(page)).toContain("rain");
	});

	test("with piano switched off the mixer has no Music group and asks nothing", async ({
		page,
	}) => {
		await switchPianoOff(page);
		const asked: string[] = [];
		page.on("request", (request) => {
			if (new URL(request.url()).pathname.startsWith("/music/")) asked.push(request.url());
		});
		await openInReader(page);
		await expect(music(page)).toHaveCount(0);
		const groups = await mixer(page).getByRole("heading", { level: 3 }).allTextContents();
		expect(groups).toEqual(["Mixes", "In your mix", "Nature", "Places", "Noise"]);
		await expect(page.getByText(/piano/i)).toHaveCount(0);
		expect(asked).toEqual([]);
		await page.goto("/tabs/settings/licenses");
		await expect(page.getByRole("button", { name: /^Ambie/ })).toBeVisible();
		await expect(page.getByText("Piano recordings")).toHaveCount(0);
	});
});

test.describe("the shipped pieces", () => {
	test.skip(!SHIPPED.isOn, "this build ships without piano");
	const TITLES = SHIPPED.titles;
	/** The title the line shows, once a piece plays. */
	const playing = async (page: Page) => {
		const shown = async () => {
			const text = (await line(page).textContent()) ?? "";
			return TITLES.find((title) => text.includes(title));
		};
		await expect.poll(shown).toBeDefined();
		return (await shown()) ?? "";
	};

	test("download, play, skip, resume and go again, through the real engine", async ({ page }) => {
		await serveShippedPieces(page, 1_000);
		await openWithEngine(page);
		await expect(line(page)).toContainText(SHIPPED.count);
		await line(page)
			.getByRole("button", { name: `Download piano pieces, ${SHIPPED.size}` })
			.click();
		const first = await playing(page);
		await expect(music(page).getByRole("button", CANCEL)).toBeVisible();
		await expect(music(page).getByRole("status")).toHaveText("Piano pieces are on this device");

		const heard = [first];
		for (let i = 1; i < TITLES.length; i++) {
			await line(page).getByRole("button", SKIP).click();
			await expect(line(page)).not.toContainText(heard[i - 1]);
			heard.push(await playing(page));
		}
		expect(heard.sort()).toEqual([...TITLES].sort());

		const last = await playing(page);
		await page.getByRole("button", STOP).click();
		await expect(line(page)).toContainText(SHIPPED.count);
		await page.getByRole("button", START).click();
		expect(await playing(page)).toBe(last);

		await page.goto("/tabs/settings/ambient-sound");
		await settled(page);
		await page.getByRole("button", { name: `Remove piano pieces · ${SHIPPED.size}` }).click();
		await expect(
			line(page).getByRole("button", { name: `Download piano pieces, ${SHIPPED.size}` }),
		).toBeVisible();
		const kept = await page.evaluate(async () => {
			const root = await navigator.storage.getDirectory();
			const music = await (await root.getDirectoryHandle("lesefluss")).getDirectoryHandle("music");
			const names: string[] = [];
			for await (const name of music.keys()) names.push(name);
			return names.filter((name) => name.endsWith(".mp3"));
		});
		expect(kept).toEqual([]);
	});

	for (const width of [390, 1280, 1920]) {
		test(`every title fits the group at ${width}`, async ({ page }) => {
			await page.setViewportSize({ width, height: 844 });
			await serveShippedPieces(page);
			await openWithEngine(page);
			await line(page)
				.getByRole("button", { name: /^Download/ })
				.click();
			await expect(music(page).getByRole("status")).toHaveText("Piano pieces are on this device");
			for (const _ of TITLES) {
				const title = await playing(page);
				expect(TITLES).toContain(title);
				expect((await music(page).boundingBox())?.height, title).toBe(76);
				expect(await sideways(page), title).toBeLessThanOrEqual(0);
				const cut = await line(page)
					.getByText(title)
					.evaluate((el) => [el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth]);
				expect(Math.max(...cut), `${title} is cut off`).toBeLessThanOrEqual(1);
				await line(page).getByRole("button", SKIP).click();
				await expect(line(page)).not.toContainText(title);
			}
		});
	}

	test("every segment of every piece decodes to the length the manifest gives", async ({
		page,
	}) => {
		await serveShippedPieces(page);
		await page.goto("/");
		for (const { id, hash, seconds, segments } of SHIPPED.pieces) {
			const decoded = await page.evaluate(
				async ({ url, ranges }) => {
					const file = await (await fetch(url)).arrayBuffer();
					const context = new OfflineAudioContext(1, 1, 44_100);
					const lengths: number[] = [];
					for (const { offset, bytes } of ranges) {
						const audio = await context.decodeAudioData(file.slice(offset, offset + bytes));
						lengths.push(audio.duration);
					}
					return lengths;
				},
				{ url: `/music/${hash}.mp3`, ranges: segments },
			);
			expect(Math.min(...decoded), id).toBeGreaterThan(0);
			// Each segment goes on for MARGIN_SECONDS on both sides.
			const played = decoded.reduce((sum, length) => sum + length - 2 * MARGIN_SECONDS, 0);
			expect(Math.abs(played - seconds), `${id}: ${played} s`).toBeLessThan(0.1);
		}
	});

	test("the licences page credits every piece", async ({ page }) => {
		await resetStorage(page);
		await page.goto("/tabs/settings/licenses");
		await page.getByRole("button", { name: "Piano recordings" }).click();
		await expect(page.getByText(SHIPPED.pieces[0].page)).toBeVisible();
		const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
		for (const {
			composer,
			title,
			performer,
			publisher,
			licence,
			licenceUrl,
			page: source,
		} of SHIPPED.pieces) {
			const by = publisher ? `${performer}, published by ${publisher}` : performer;
			expect(text).toContain(
				`${composer}: ${title} Played by ${by} ${source} ${licence}: ${licenceUrl} Changes:`,
			);
		}
	});
});
