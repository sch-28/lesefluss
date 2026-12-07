import { expect, test } from "@playwright/test";
import { type HarnessWindow, openHarness, sectionStart } from "./helpers/layout-harness";
import { atMost, measured } from "./release-gate/metrics";

/**
 * LESE-80.1 open budget on a synthetic book of Proust volume scale (60
 * chapters of 3000 words): from the stored text to the second frame of the
 * first render, at 1x and 4x CPU throttle, in both reading modes.
 */
const WORDS = 3000;

for (const throttle of [1, 4] as const) {
	for (const mode of ["scroll", "page"] as const) {
		test(`a ${mode}-mode open of a long book stays within the open budget at ${throttle}x CPU`, async ({
			page,
		}) => {
			test.setTimeout(120_000);
			await page.setViewportSize({ width: 390, height: 800 });
			// A small harness first, so the throttle is set on the renderer that then loads the big book.
			await openHarness(page, { mode, sections: 1, words: 10 });
			const cdp = await page.context().newCDPSession(page);
			await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
			await openHarness(page, { mode, sections: 60, words: WORDS, start: sectionStart(24, WORDS) });
			const openMs = measured(
				"openMs",
				throttle,
				await page.evaluate(() => (window as unknown as HarnessWindow).harness.opened),
			);
			await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
			test.info().annotations.push({
				type: "measured",
				description: JSON.stringify({ throttle, mode, openMs }),
			});
			expect(openMs).toBeLessThanOrEqual(atMost("openMs", throttle));
		});
	}
}
