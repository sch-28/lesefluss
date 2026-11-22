import { readFileSync } from "node:fs";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { type HarnessWindow, openHarness, sectionStart } from "./helpers/layout-harness";
import { atMost, measured } from "./release-gate/metrics";

/**
 * LESE-92.2 ac-1 on a synthetic book of Proust volume scale (60 chapters of
 * 3000 words): scroll through 30 sections, then change the font size at 1x
 * and 4x CPU throttle. The kept line holds, the change is fast, and the
 * renderer's memory stays bounded.
 */
const WORDS = 3000;
const SECTIONS = 60;

/** Proportional set size of the largest renderer process, in MB (Linux /proc). */
async function rendererMb(browser: Browser): Promise<number> {
	const cdp = await browser.newBrowserCDPSession();
	const { processInfo } = (await cdp.send("SystemInfo.getProcessInfo")) as {
		processInfo: { type: string; id: number }[];
	};
	await cdp.detach();
	let largest = 0;
	for (const { type, id } of processInfo) {
		if (type !== "renderer") continue;
		const pss = /Pss:\s+(\d+) kB/.exec(readFileSync(`/proc/${id}/smaps_rollup`, "utf8"));
		if (pss) largest = Math.max(largest, Number(pss[1]) / 1024);
	}
	return largest;
}

async function waitScrolled(page: Page, dy: number) {
	const ended = page.evaluate(
		() =>
			new Promise((resolve) => {
				document
					.querySelector(".lf-scroll")
					?.addEventListener("scrollend", resolve, { once: true });
				setTimeout(resolve, 3000);
			}),
	);
	await page.mouse.wheel(0, dy);
	await ended;
	await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
}

/**
 * Changes the font size; resolves with the ms until two frames later and how
 * far the kept word's line moved, read off its `w<index>` token on screen.
 */
function changeFont(page: Page, px: number) {
	return page.evaluate(async (size) => {
		const kept = `w${(window as unknown as HarnessWindow).harness.controller.kept().word}`;
		const walker = document.createTreeWalker(
			document.querySelector(".lf-reader") as Node,
			NodeFilter.SHOW_TEXT,
		);
		const range = document.createRange();
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const at = ` ${node.textContent} `.indexOf(` ${kept} `);
			if (at < 0) continue;
			range.setStart(node, at);
			range.setEnd(node, at + 1);
			break;
		}
		const before = range.getBoundingClientRect();
		if (before.height === 0) throw new Error(`${kept} is not on screen`);
		const start = performance.now();
		(document.getElementById("host") as HTMLElement).style.fontSize = `${size}px`;
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		const ms = performance.now() - start;
		return { ms, shift: Math.abs(range.getBoundingClientRect().top - before.top) };
	}, px);
}

test("30 sections, then a font change: kept line, time and memory (LESE-92.2 ac-1)", async ({
	browser,
	page,
}) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 390, height: 800 });
	await openHarness(page, { sections: SECTIONS, words: WORDS, start: sectionStart(5, WORDS) });
	await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
	const cdp = await page.context().newCDPSession(page);
	const settleMemory = async () => {
		await cdp.send("HeapProfiler.collectGarbage");
		await page.waitForTimeout(1000);
	};
	await settleMemory();
	const openMb = measured("memoryMb", 1, await rendererMb(browser));

	const target = sectionStart(35, WORDS);
	await page.mouse.move(195, 400);
	for (let step = 0; step < 400; step++) {
		await waitScrolled(page, 6000);
		const word = await page.evaluate(
			() => (window as unknown as HarnessWindow).harness.controller.kept().word,
		);
		if (word >= target) break;
	}
	expect(
		await page.evaluate(() => (window as unknown as HarnessWindow).harness.controller.kept().word),
	).toBeGreaterThanOrEqual(target);
	await settleMemory();
	const nodes = await page.evaluate(() => document.getElementsByTagName("*").length);
	const heapMb =
		((await cdp.send("Runtime.getHeapUsage")) as { usedSize: number }).usedSize / 2 ** 20;
	const scrolledMb = await rendererMb(browser);
	const growthMb = measured("memoryGrowthMb", 1, scrolledMb - openMb);

	const fast = await changeFont(page, 22);
	await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
	const slow = await changeFont(page, 18);
	await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
	measured("fontChangeMs", 1, fast.ms);
	measured("fontChangeMs", 4, slow.ms);
	test.info().annotations.push({
		type: "measured",
		description: JSON.stringify({ openMb, scrolledMb, nodes, heapMb, fast, slow }),
	});

	expect(fast.shift).toBeLessThanOrEqual(1);
	expect(slow.shift).toBeLessThanOrEqual(1);
	expect(fast.ms).toBeLessThanOrEqual(atMost("fontChangeMs", 1));
	expect(slow.ms).toBeLessThanOrEqual(atMost("fontChangeMs", 4));
	expect(openMb).toBeLessThanOrEqual(atMost("memoryMb", 1));
	expect(growthMb).toBeLessThanOrEqual(atMost("memoryGrowthMb", 1));
});
