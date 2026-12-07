import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { appWindow, closeApp, type LaunchedApp, launchApp, reachLibrary } from "../helpers/launch";

type DeepLinkState = {
	coldStartUrls: string[][];
	deepLinkDrains: string[][];
	deepLinkDeliveries: string[][];
};

function recorded(app: ElectronApplication): Promise<DeepLinkState> {
	return app.evaluate(() => {
		const state = (globalThis as typeof globalThis & { __LESEFLUSS_E2E__: DeepLinkState })
			.__LESEFLUSS_E2E__;
		return {
			coldStartUrls: state.coldStartUrls,
			deepLinkDrains: state.deepLinkDrains,
			deepLinkDeliveries: state.deepLinkDeliveries,
		};
	});
}

/** What a second `lesefluss <url>` does: the OS hands the argv to the running instance. */
function openFromSecondInstance(app: ElectronApplication, url: string): Promise<void> {
	return app.evaluate(({ app }, link) => {
		app.emit("second-instance", {}, ["/usr/bin/lesefluss", "--some-flag", link], "");
	}, url);
}

/** Subscribes on the page the way the app does, and collects what arrives. */
async function listenOnPage(page: Page): Promise<void> {
	await page.evaluate(() => {
		const w = window as unknown as {
			__opened: string[];
			__LESEFLUSS_DESKTOP__: { deepLink: { onOpenUrl(h: (urls: string[]) => void): () => void } };
		};
		w.__opened = [];
		w.__LESEFLUSS_DESKTOP__.deepLink.onOpenUrl((urls) => w.__opened.push(...urls));
	});
}

function openedOnPage(page: Page): Promise<string[]> {
	return page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
}

let launched: LaunchedApp | undefined;
test.afterEach(async () => {
	await closeApp(launched);
	launched = undefined;
});

test("a cold start link reaches the app once, through the launch list", async () => {
	const link = "lesefluss://book/cold-start";
	launched = await launchApp([link]);
	const { app } = launched;
	const page = await appWindow(app);
	await reachLibrary(page);

	await expect.poll(async () => (await recorded(app)).deepLinkDrains).toEqual([[link]]);
	const state = await recorded(app);
	expect(state.coldStartUrls).toEqual([[link]]);
	expect(state.deepLinkDeliveries).toEqual([]);
});

test("a link from a second instance reaches the running app once", async () => {
	launched = await launchApp();
	const { app } = launched;
	const page = await appWindow(app);
	await reachLibrary(page);
	await expect.poll(async () => (await recorded(app)).deepLinkDrains).toEqual([[]]);
	await listenOnPage(page);

	await openFromSecondInstance(app, "lesefluss://book/hot");
	await expect.poll(() => openedOnPage(page)).toEqual(["lesefluss://book/hot"]);
	expect((await recorded(app)).deepLinkDeliveries).toEqual([["lesefluss://book/hot"]]);
	expect(await openedOnPage(page)).toEqual(["lesefluss://book/hot"]);
});

test("after a reload the new page asks again and still gets each link once", async () => {
	launched = await launchApp();
	const { app } = launched;
	const page = await appWindow(app);
	await reachLibrary(page);
	await page.reload();
	await reachLibrary(page);
	await expect.poll(async () => (await recorded(app)).deepLinkDrains).toEqual([[], []]);
	await listenOnPage(page);

	await openFromSecondInstance(app, "lesefluss://book/after-reload");
	await expect.poll(() => openedOnPage(page)).toEqual(["lesefluss://book/after-reload"]);
	expect((await recorded(app)).deepLinkDeliveries).toEqual([["lesefluss://book/after-reload"]]);
});
