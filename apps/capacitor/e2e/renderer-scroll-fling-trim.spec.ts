import { type CDPSession, expect, type Page, test } from "@playwright/test";
import { type HarnessWindow, openHarness, sectionStart } from "./helpers/layout-harness";

/**
 * LESE-381: a touch fling through short sections, past the mounted-section cap,
 * keeps its momentum while sections above go, and the text on screen holds still.
 * LESE-383: the same upward, past the sections mounted when the book opened.
 * On the Pixel the fling stopped dead: at the cap nothing mounted below until the
 * scroll rested, so the fling ran into the end of the mounted text.
 */
const PHONE = { width: 390, height: 800 };
const WORDS = 100;

type Probe = {
	frames: { top: number; blank: boolean }[];
	/** Sections taken out above the one on screen. */
	removedAbove: number;
	shifts: number[];
	/** Sections taken into the reserve at the top while the scroll ran. */
	holds: number;
	/** How far the text at the top of the screen moved when the scroll came to rest. */
	restShift: number | null;
	scrollEnds: number;
	ended: boolean;
};

const probeOf = (page: Page) => page.evaluate(() => (window as unknown as { probe: Probe }).probe);

/** Records each frame up to the `ends`th scrollend; the layout at rest is the trim specs' to check. */
function installProbe(ends: number) {
	const viewport = document.querySelector(".lf-scroll") as HTMLElement;
	const flow = document.querySelector(".lf-reader") as HTMLElement;
	const probe: Probe = {
		frames: [],
		removedAbove: 0,
		shifts: [],
		holds: 0,
		restShift: null,
		scrollEnds: 0,
		ended: false,
	};
	/** A text node on screen and its place in the scrolled content, which no drop above may move. */
	let ref: { node: Node; at: number } | null = null;
	const placeOf = (node: Node) => {
		const range = document.createRange();
		range.selectNodeContents(node);
		return range.getBoundingClientRect().top + viewport.scrollTop;
	};
	const box = viewport.getBoundingClientRect();
	const x = box.left + box.width / 2;
	const snap = () => {
		const caret = document.caretRangeFromPoint(x, box.top + box.height / 2);
		ref = caret ? { node: caret.startContainer, at: placeOf(caret.startContainer) } : null;
	};
	const sectionAt = (y: number) =>
		document.elementFromPoint(x, y)?.closest<HTMLElement>(".lf-section") ?? null;
	/** A spacer on screen, or no text left at all, is a gap; the margin between sections is not. */
	const gapAt = (y: number) => {
		const hit = document.elementFromPoint(x, y);
		return !hit?.closest(".lf-reader") || !!hit.closest(".lf-spacer");
	};
	new MutationObserver((records) => {
		const onScreen = Number(sectionAt(box.top + box.height / 2)?.dataset.section ?? -1);
		for (const r of records) {
			if ((r.previousSibling as Element | null)?.classList.contains("lf-spacer"))
				probe.holds += r.removedNodes.length;
			for (const node of r.removedNodes as NodeListOf<HTMLElement>)
				if (node.classList.contains("lf-section") && Number(node.dataset.section) < onScreen)
					probe.removedAbove++;
		}
	}).observe(flow, { childList: true });
	const viewTopOf = (node: Node) => {
		const range = document.createRange();
		range.selectNodeContents(node);
		return range.getBoundingClientRect().top;
	};
	// Capture on the document runs ahead of the layout's own scrollend, which refits the reserve.
	document.addEventListener(
		"scrollend",
		() => {
			if (probe.scrollEnds + 1 < ends) return;
			const caret = document.caretRangeFromPoint(x, box.top + 40);
			if (!caret) return;
			const at = viewTopOf(caret.startContainer);
			requestAnimationFrame(() => {
				probe.restShift = Math.abs(viewTopOf(caret.startContainer) - at);
			});
		},
		{ capture: true },
	);
	viewport.addEventListener("scrollend", () => {
		probe.scrollEnds++;
		probe.ended = probe.scrollEnds >= ends;
	});
	const frame = () => {
		if (probe.ended) return;
		if (ref?.node.isConnected) probe.shifts.push(Math.abs(placeOf(ref.node) - ref.at));
		const blank = [0.1, 0.5, 0.9].some((f) => gapAt(box.top + f * box.height));
		probe.frames.push({ top: viewport.scrollTop, blank });
		snap();
		requestAnimationFrame(frame);
	};
	snap();
	requestAnimationFrame(frame);
	(window as unknown as { probe: Probe }).probe = probe;
}

/** A quick swipe from `fromY` to `toY` that lifts the finger at speed, so the compositor flings. */
async function swipe(cdp: CDPSession, fromY: number, toY: number) {
	const x = PHONE.width / 2;
	const step = (toY - fromY) / 4;
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: [{ x, y: fromY }],
	});
	for (let i = 1; i <= 4; i++)
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: [{ x, y: fromY + i * step }],
		});
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** The frame-to-frame scroll steps from frame `from` on, trailing rest frames cut. */
const stepsOf = (probe: Probe, from = 0) => {
	const frames = probe.frames.slice(from);
	const deltas = frames.slice(1).map((f, i) => f.top - frames[i].top);
	return deltas.slice(0, deltas.findLastIndex((d) => d !== 0) + 1);
};

const restedProbe = async (page: Page) => {
	await page.waitForFunction(
		() => (window as unknown as { probe: Probe }).probe.restShift !== null,
		null,
		{ timeout: 20_000 },
	);
	return probeOf(page);
};

/** A fling that runs on and slows to a stop, with the text holding still throughout. */
function expectSmoothFling(probe: Probe, steps: number[]) {
	expect(steps.length, "the fling runs on after the finger lifts").toBeGreaterThan(40);
	// A fling slows to a stop; one that meets the end of the mounted text stops from speed.
	expect(Math.abs(steps.at(-1) ?? 0), "the fling comes to rest gradually").toBeLessThanOrEqual(3);
	expect(Math.max(...probe.shifts), "no text moves within the content").toBeLessThanOrEqual(1);
	expect(
		probe.frames.some((f) => f.blank),
		"no frame shows a gap in the text",
	).toBe(false);
	expect(probe.restShift, "dropping the spacers at rest moves no text").toBeLessThanOrEqual(1);
}

test.use({ viewport: PHONE, hasTouch: true });

test.beforeEach(async ({ page }) => {
	await openHarness(page, { sections: 60, words: WORDS, start: sectionStart(6, WORDS) });
	await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
});

test("a touch fling past the cap keeps its momentum while sections above are dropped", async ({
	page,
}) => {
	await page.evaluate(installProbe, 1);
	const cdp = await page.context().newCDPSession(page);
	await swipe(cdp, 760, 0);
	const probe = await restedProbe(page);
	const steps = stepsOf(probe);
	test.info().annotations.push({ type: "measured", description: JSON.stringify(steps) });

	expect(probe.removedAbove, "the fling dropped sections above").toBeGreaterThan(0);
	expect(Math.min(...steps), "no scrollTop write pulls the view back").toBeGreaterThanOrEqual(0);
	expectSmoothFling(probe, steps);
});

test("a fling back up over the dropped sections shows their text again", async ({ page }) => {
	// The second swipe's touch stops the first fling: that is the first scrollend.
	await page.evaluate(installProbe, 2);
	const cdp = await page.context().newCDPSession(page);
	await swipe(cdp, 760, 0);
	await page.waitForFunction(
		() => (window as unknown as { probe: Probe }).probe.removedAbove >= 3,
		null,
		{ timeout: 20_000 },
	);
	const turn = (await probeOf(page)).frames.length - 1;
	await swipe(cdp, 40, 800);
	const probe = await restedProbe(page);
	const downTop = probe.frames[turn].top;
	const up = stepsOf(probe, turn).filter(
		(d, i, all) => d < 0 || all.slice(0, i).some((u) => u < 0),
	);
	test.info().annotations.push({ type: "measured", description: JSON.stringify(up) });

	expect(Math.max(...up), "no scrollTop write pushes the view back down").toBeLessThanOrEqual(0);
	expect(probe.frames.at(-1)?.top ?? 0, "it went back past where it turned").toBeLessThan(
		downTop - 2 * PHONE.height,
	);
	expect(probe.holds, "no section is swapped out and back in a loop").toBeLessThanOrEqual(40);
	expectSmoothFling(probe, up);
});

test("an upward fling past the text mounted at the start keeps going (LESE-383)", async ({
	page,
}) => {
	await openHarness(page, { sections: 60, words: WORDS, start: sectionStart(30, WORDS) });
	await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
	const firstMounted = await page.evaluate(
		() => (window as unknown as HarnessWindow).harness.layout.mountedSections()[0],
	);
	await page.evaluate(installProbe, 1);
	const cdp = await page.context().newCDPSession(page);
	await swipe(cdp, 40, 800);
	const probe = await restedProbe(page);
	const steps = stepsOf(probe);
	test.info().annotations.push({ type: "measured", description: JSON.stringify(steps) });
	const onTop = await page.evaluate(() =>
		Number(
			document.elementFromPoint(195, 400)?.closest<HTMLElement>(".lf-section")?.dataset.section ??
				-1,
		),
	);

	expect(onTop, "the fling ran past the sections mounted at the start").toBeLessThan(firstMounted);
	expect(Math.max(...steps), "no scrollTop write pushes the view back down").toBeLessThanOrEqual(0);
	expectSmoothFling(probe, steps);
});
