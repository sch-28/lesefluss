import { expect, test } from "@playwright/test";
import { appWindow, closeApp, type LaunchedApp, launchApp, reachLibrary } from "../helpers/launch";

let launched: LaunchedApp;
test.beforeAll(async () => {
	launched = await launchApp();
});
test.afterAll(async () => {
	await closeApp(launched);
});

test("the library does not send the desktop reader to the Android app", async () => {
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	await expect(page.getByText("Some features need the Android app")).toHaveCount(0);
});

test("settings: no web card, and Listen says when this computer has no voices", async () => {
	const page = await appWindow(launched.app);
	await page.getByRole("link", { name: "Settings" }).first().click();
	const listen = page.getByRole("link", { name: /Listen/ }).first();
	await listen.waitFor();
	await expect(page.getByText("These need the Android app")).toHaveCount(0);

	const voiceCount = await page.evaluate(
		() =>
			new Promise<number>((resolve) => {
				const voices = speechSynthesis.getVoices();
				if (voices.length > 0) return resolve(voices.length);
				speechSynthesis.addEventListener("voiceschanged", () =>
					resolve(speechSynthesis.getVoices().length),
				);
				setTimeout(() => resolve(speechSynthesis.getVoices().length), 1500);
			}),
	);
	if (voiceCount === 0) await expect(listen).toContainText("Not available on this computer");
	else await expect(listen).not.toContainText("Not available on this computer");
});
