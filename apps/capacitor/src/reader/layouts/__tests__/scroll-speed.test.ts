// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	FAST_FILL_VIEWPORTS,
	FAST_PX_PER_MS,
	FILL_VIEWPORTS,
	trackScrollSpeed,
} from "../scroll-speed";

function track() {
	let t = 0;
	const speed = trackScrollSpeed(() => t);
	return {
		speed,
		scrollTo(top: number, afterMs: number) {
			t += afterMs;
			speed.scrolled(top);
		},
	};
}

describe("how far ahead the scroll layout mounts (LESE-275)", () => {
	it("keeps the base reach for a slow scroll and before any scroll", () => {
		const { speed, scrollTo } = track();
		expect(speed.fillViewports(false)).toBe(FILL_VIEWPORTS);
		scrollTo(0, 16);
		scrollTo(16, 16);
		expect(speed.fillViewports(false)).toBe(FILL_VIEWPORTS);
	});

	it("I2q: reaches further while a fling runs fast, so a stacked fling finds text mounted", () => {
		const { speed, scrollTo } = track();
		scrollTo(0, 16);
		scrollTo(16 * FAST_PX_PER_MS * 3, 16);
		expect(speed.fillViewports(false)).toBe(FAST_FILL_VIEWPORTS);
	});

	it("falls back once the fling slows, and at idle whatever the last speed", () => {
		const { speed, scrollTo } = track();
		scrollTo(0, 16);
		scrollTo(200, 16);
		expect(speed.fillViewports(false)).toBe(FAST_FILL_VIEWPORTS);
		expect(speed.fillViewports(true)).toBe(FILL_VIEWPORTS);
		scrollTo(210, 16);
		expect(speed.fillViewports(false)).toBe(FILL_VIEWPORTS);
	});

	it("measures a scroll after a pause from the pause, not as one huge jump", () => {
		const { speed, scrollTo } = track();
		scrollTo(0, 16);
		scrollTo(5000, 60_000);
		expect(speed.fillViewports(false)).toBe(FILL_VIEWPORTS);
	});

	it("counts no speed for the layout's own scroll, a compensation or a jump", () => {
		const { speed, scrollTo } = track();
		scrollTo(0, 16);
		speed.rebase(20_000);
		scrollTo(20_010, 200);
		expect(speed.fillViewports(false)).toBe(FILL_VIEWPORTS);
	});
});
