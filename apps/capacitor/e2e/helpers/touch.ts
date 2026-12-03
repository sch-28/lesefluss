import type { Page } from "@playwright/test";

/** A quick horizontal touch swipe; a mouse drag over text selects it instead. */
export async function touchSwipe(page: Page, fromX: number, toX: number, y: number) {
	const cdp = await page.context().newCDPSession(page);
	try {
		await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchStart",
			touchPoints: [{ x: fromX, y }],
		});
		for (let i = 1; i <= 6; i++) {
			await cdp.send("Input.dispatchTouchEvent", {
				type: "touchMove",
				touchPoints: [{ x: fromX + ((toX - fromX) * i) / 6, y }],
			});
		}
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	} finally {
		await cdp.detach();
	}
}
