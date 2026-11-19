// E1 renderer spike driver (LESE-80.1): runs the drift scenarios and the
// performance metrics against the dev page at /spikes/e1/renderer/.
// Usage: node measure-renderer.mjs <base url> <book file> <cache dir> <out json>
// The book file is an EPUB from outside the repo; its imported text is cached as JSON.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium } from "@playwright/test";

const [base, bookFile, cacheDir, outFile] = process.argv.slice(2);
if (!outFile) throw new Error("usage: measure-renderer.mjs <base> <book> <cacheDir> <out>");
const URL_PATH = `${base}/spikes/e1/renderer/`;
const PHONE = { width: 412, height: 915 };
const cacheFile = join(cacheDir, `${basename(bookFile)}.json`);

const pct = (xs, p) => {
	if (!xs.length) return null;
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const round = (x) => (x === null ? null : Math.round(x * 10) / 10);

/** Pre-registered on LESE-80.1 (decision of 2026-11-19); the 4x column is the phone proxy. */
const THRESHOLDS = {
	1: {
		fpsMin: 55,
		frameP95: 25,
		longTasks: 0,
		turnP95: 50,
		openMs: 500,
		heapMb: 150,
		growthMb: 50,
		fontMs: 300,
	},
	4: {
		fpsMin: 50,
		frameP95: 33,
		longTasks: 0,
		turnP95: 100,
		openMs: 1500,
		heapMb: 150,
		growthMb: 50,
		fontMs: 1000,
	},
};

function verdicts(rate, m) {
	const t = THRESHOLDS[rate];
	const out = {};
	const atMost = (name, value, max) => {
		if (value !== undefined && value !== null) out[name] = { value, max, ok: value <= max };
	};
	atMost("openMs", m.openMs, t.openMs);
	atMost("heapAfterOpenMb", m.heapAfterOpenMb, t.heapMb);
	atMost("fontChangeMs", m.fontChangeMs, t.fontMs);
	atMost("turnLatencyP95", m.turnLatencyP95, t.turnP95);
	atMost("heapGrowthMb", m.heapGrowthMb, t.growthMb);
	if (m.fling) {
		out.flingFps = { value: m.fling.fpsMedian, min: t.fpsMin, ok: m.fling.fpsMedian >= t.fpsMin };
		atMost("flingFrameP95", m.fling.frameP95, t.frameP95);
		atMost("flingLongTasks", m.fling.longTasks, t.longTasks);
	}
	return out;
}

async function newPage({ frameControl = false } = {}) {
	const args = frameControl
		? ["--enable-begin-frame-control", "--run-all-compositor-stages-before-draw"]
		: [];
	const context = await chromium.launchPersistentContext("", {
		viewport: PHONE,
		hasTouch: true,
		args: [...args, "--enable-precise-memory-info"],
	});
	let page = context.pages()[0] ?? (await context.newPage());
	let frameMs = 16;
	let open = true;
	if (frameControl) {
		const created = context.waitForEvent("page");
		const cdp = await context.newCDPSession(page);
		await cdp.send("Target.createTarget", { url: "about:blank", enableBeginFrameControl: true });
		const opener = page;
		page = await created;
		await opener.close();
		const frames = await context.newCDPSession(page);
		void (async () => {
			while (open) {
				await frames.send("HeadlessExperimental.beginFrame", { interval: frameMs }).catch(() => {});
				await new Promise((r) => setTimeout(r, frameMs));
			}
		})();
	}
	const cdp = await context.newCDPSession(page);
	await page.goto(URL_PATH);
	return {
		page,
		cdp,
		setFrameMs: (ms) => {
			frameMs = ms;
		},
		close: async () => {
			open = false;
			await context.close();
		},
	};
}

async function loadBook(page) {
	const file = existsSync(cacheFile) ? cacheFile : bookFile;
	const t0 = Date.now();
	const loaded = page.waitForFunction(() => document.title.startsWith("loaded"), null, {
		timeout: 900_000,
		polling: 500,
	});
	await page.setInputFiles("#file", file);
	await loaded;
	const importMs = Date.now() - t0;
	if (file === bookFile) {
		mkdirSync(cacheDir, { recursive: true });
		writeFileSync(cacheFile, await page.evaluate(() => window.__spike.exportBook()));
	}
	return importMs;
}

const heap = async (cdp) => {
	await cdp.send("HeapProfiler.collectGarbage");
	const { usedSize } = await cdp.send("Runtime.getHeapUsage");
	return usedSize / 1048576;
};

const settle = (page, ms = 600) => page.waitForTimeout(ms);
const S = (page, fn, arg) => page.evaluate(fn, arg);
const state = (page) =>
	S(page, () => ({
		saved: window.__spike.saved(),
		saves: window.__spike.saves().length,
		first: window.__spike.firstVisible(),
		word: window.__spike.word(),
	}));
const visible = (page, w) => S(page, (x) => window.__spike.isVisible(x), w);

/**
 * One drift check: the saved word and the controller's word must equal `expected`, on screen.
 * `atTop` (scroll mode) also wants the word on the viewport's first line, not just anywhere visible.
 */
async function check(page, name, expected, { atTop = false, ...extra } = {}) {
	const s = await state(page);
	const onScreen = await visible(page, s.saved);
	const offset = await S(page, (w) => window.__spike.wordOffset(w), s.saved);
	const fontSize = await S(page, () => window.__spike.fontSize());
	const topLine = !atTop || offset === null || (offset > -2 && offset < fontSize * 2);
	const ok =
		s.saved === expected && s.word === expected && onScreen && topLine && (extra.ok ?? true);
	return {
		name,
		...extra,
		ok,
		expected,
		saved: s.saved,
		word: s.word,
		onScreen,
		offset: offset === null ? null : round(offset),
		drift: s.saved - expected,
	};
}

/** Frames from touchStart to the fling's scrollend only, so idle frames do not pad the median. */
async function measuredFling(page, cdp, distance) {
	await S(page, () => window.__spike.startFrames());
	const ended = S(page, () => window.__spike.nextScrollEnd(5000));
	await fling(page, cdp, distance);
	const settled = await ended;
	const sample = await S(page, () => window.__spike.stopFrames());
	return { ...sample, settled };
}

async function scrollCenter(page) {
	const box = await page.locator(".spike-scroll").boundingBox();
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** A held CDP touch drag released at speed, so Chrome flings; synthesizeScrollGesture does not scroll headless. */
async function fling(page, cdp, distance) {
	const { x, y: mid } = await scrollCenter(page);
	const steps = 40;
	let y = mid + 300;
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
	for (let i = 0; i < steps; i++) {
		y -= distance / steps;
		await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
		await new Promise((r) => setTimeout(r, 8));
	}
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

function frameStats(frames, longTasks) {
	const deltas = frames.slice(2);
	const median = pct(deltas, 50);
	return {
		fpsMedian: median ? round(1000 / median) : null,
		frameP95: round(pct(deltas, 95)),
		longTasks: longTasks.filter((d) => d > 50).length,
		frames: deltas.length,
	};
}

async function scenarios(page, cdp, mode, startWord) {
	const results = [];
	const metrics = {};
	metrics.openMs = round(await S(page, ([m, w]) => window.__spike.open(m, w), [mode, startWord]));
	await settle(page, 300);
	metrics.heapAfterOpenMb = round(await heap(cdp));
	results.push(await check(page, "open", startWord, { ok: (await state(page)).saves === 0 }));

	if (mode === "page") {
		await page
			.locator("#reader")
			.click({ position: { x: 5, y: 5 } })
			.catch(() => {});
		await S(page, () => window.__spike.turnLatencies());
		const before = await state(page);
		const t0 = Date.now();
		for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight", { delay: 0 });
		const turnsMs = Date.now() - t0;
		await settle(page);
		const forward = (await S(page, () => window.__spike.saves()))
			.slice(before.saves)
			.map((s) => s.word);
		const rising = forward.every((w, i) => i === 0 || w > forward[i - 1]);
		const after = await state(page);
		results.push(
			await check(page, "fast page turns", after.first, {
				ok: forward.length === 20 && rising,
				turnsMs,
				newSaves: forward.length,
			}),
		);
		for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
		await settle(page);
		const back = await state(page);
		const backSaves = (await S(page, () => window.__spike.saves().slice(-5))).map((s) => s.word);
		const retraced = forward.slice(14, 19).reverse();
		results.push(
			await check(page, "page turns back", back.first, {
				ok: back.saves - after.saves === 5 && backSaves.every((w, i) => w === retraced[i]),
				backSaves,
				retraced,
			}),
		);
		const lat = await S(page, () => window.__spike.turnLatencies());
		metrics.turnLatencyP95 = round(pct(lat, 95));
		metrics.turnLatencyMedian = round(pct(lat, 50));
	} else {
		const frames = [];
		const longTasks = [];
		let unsettled = 0;
		for (let i = 0; i < 5; i++) {
			const f = await measuredFling(page, cdp, 600);
			frames.push(...f.frames.slice(2));
			longTasks.push(...f.longTasks);
			if (!f.settled) unsettled++;
			await settle(page, 500);
		}
		Object.assign(metrics, { fling: { ...frameStats([0, 0, ...frames], longTasks), unsettled } });
		const s = await state(page);
		results.push(await check(page, "fling save", s.first, { ok: s.saves >= 1 }));

		const savesBeforeTap = s.saves;
		const tapEnded = S(page, () => window.__spike.nextScrollEnd(5000));
		await fling(page, cdp, 900);
		await page.waitForTimeout(60);
		const tap = await scrollCenter(page);
		await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [tap] });
		await page.waitForTimeout(150);
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		await tapEnded;
		await settle(page, 500);
		const afterTap = await state(page);
		results.push(
			await check(page, "tap stops fling", afterTap.first, {
				ok: afterTap.saves > savesBeforeTap,
			}),
		);

		const heapBefore = await heap(cdp);
		await S(page, () => window.__spike.startFrames());
		const t0 = Date.now();
		let mounted = 0;
		for (let i = 0; i < 400 && mounted < 30; i++) {
			const { x, y } = await scrollCenter(page);
			await page.mouse.move(x, y);
			await page.mouse.wheel(0, 20000);
			await page.waitForTimeout(40);
			mounted = await S(page, () => window.__spike.mounted());
		}
		const session = await S(page, () => window.__spike.stopFrames());
		metrics.sessionFrames = frameStats(session.frames, session.longTasks);
		await settle(page, 800);
		metrics.domNodes = (await cdp.send("Memory.getDOMCounters")).nodes;
		metrics.sessionMounted = await S(page, () => window.__spike.mounted());
		metrics.sessionMs = Date.now() - t0;
		metrics.heapGrowthMb = round((await heap(cdp)) - heapBefore);
		results.push(await check(page, "30-section scroll session", (await state(page)).first));

		const shifts = [];
		for (let i = 0; i < 60 && shifts.length < 3; i++) {
			const { x, y } = await scrollCenter(page);
			await page.mouse.move(x, y);
			await page.mouse.wheel(0, -20000);
			await page.waitForTimeout(150);
			shifts.push(...(await S(page, () => window.__spike.idleShifts())));
		}
		await settle(page, 600);
		shifts.push(...(await S(page, () => window.__spike.idleShifts())));
		metrics.idleShifts = shifts.map(round);
		// The upward wheel ends on a section start; the font check below needs a mid-section word.
		const c = await scrollCenter(page);
		await page.mouse.move(c.x, c.y);
		await page.mouse.wheel(0, 300);
		await settle(page, 600);
		results.push(
			await check(page, "idle prepend keeps the line", (await state(page)).first, {
				ok: shifts.length >= 1 && shifts.every((d) => Math.abs(d) <= 1),
				prepends: shifts.length,
			}),
		);
	}

	let kept = (await state(page)).saved;
	const savesBefore = (await state(page)).saves;
	const sectionStarts = await S(page, () =>
		Array.from({ length: window.__spike.sectionCount() }, (_, i) => window.__spike.sectionStart(i)),
	);
	const midSection = !sectionStarts.includes(kept);
	metrics.mountedAtFontChange = await S(page, () => window.__spike.mounted());
	metrics.fontChangeMs = round(await S(page, () => window.__spike.setFont(22)));
	await settle(page, 300);
	const atTop = mode === "scroll";
	results.push(
		await check(page, "font change mid-section", kept, {
			ok: midSection && (mode === "page" || metrics.mountedAtFontChange >= 30),
			atTop,
		}),
	);
	await S(page, () => window.__spike.setFont(18));
	await settle(page, 300);
	results.push(await check(page, "font change back", kept, { atTop }));

	await page.setViewportSize({ width: PHONE.height, height: PHONE.width });
	await settle(page, 400);
	results.push(await check(page, "rotation to landscape", kept, { atTop }));
	await page.setViewportSize(PHONE);
	await settle(page, 400);
	results.push(
		await check(page, "rotation back", kept, {
			ok: (await state(page)).saves === savesBefore,
			atTop,
		}),
	);

	await S(page, ([m, w]) => window.__spike.open(m, w), [mode, kept]);
	await settle(page, 1000);
	results.push(
		await check(page, "reopen without input", kept, {
			ok: (await state(page)).saves === 0,
			atTop,
		}),
	);

	await S(page, (w) => window.__spike.remount(Math.max(0, w - 5000)), kept);
	await settle(page, 600);
	results.push(
		await check(page, "double mount with stale seed", kept, {
			ok: (await state(page)).saves === 0,
			atTop,
		}),
	);

	const spoken = await S(page, () => window.__spike.voice(60, 15));
	await settle(page, 300);
	results.push(await check(page, "read-aloud follow", kept + 60, { spoken }));

	kept += 60;
	await S(page, () => window.__spike.toRsvp());
	const rsvpStart = (await state(page)).word;
	const flashed = await S(page, () => window.__spike.rsvp(40, 10));
	const savesAtSwitch = (await state(page)).saves;
	await S(page, (m) => window.__spike.toView(m), mode);
	await settle(page, 600);
	results.push(
		await check(page, "rsvp to view switch", kept + 40, {
			ok: rsvpStart === kept && (await state(page)).saves === savesAtSwitch,
			rsvpStart,
			flashed,
		}),
	);
	return { results, metrics };
}

async function lowFrameRate(startWord) {
	const fp = await newPage({ frameControl: true });
	const { page } = fp;
	const out = [];
	try {
		await loadBook(page);
		fp.setFrameMs(1000);
		await S(page, ([m, w]) => window.__spike.open(m, w), ["page", startWord]);
		await page
			.locator("#reader")
			.click({ position: { x: 5, y: 5 } })
			.catch(() => {});
		for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight", { delay: 0 });
		await settle(page, 3000);
		const s = await state(page);
		out.push(await check(page, "1 fps fast page turns", s.first, { ok: s.saves === 20 }));

		await S(page, ([m, w]) => window.__spike.open(m, w), ["scroll", startWord]);
		await settle(page, 2500);
		await S(page, () => window.__spike.startFrames());
		for (let i = 0; i < 3; i++) {
			await fling(page, fp.cdp, 600);
			await settle(page, 3000);
		}
		await settle(page, 6000);
		const { frames } = await S(page, () => window.__spike.stopFrames());
		const frameMedian = pct(frames.slice(1), 50);
		const t = await state(page);
		out.push(
			await check(page, "1 fps scroll", t.first, {
				ok: t.saves >= 1 && frameMedian >= 500,
				frameMedian: round(frameMedian),
			}),
		);
		await S(page, () => window.__spike.setFont(22));
		await settle(page, 3000);
		out.push(await check(page, "1 fps font change", t.saved, { atTop: true }));
	} finally {
		await fp.close();
	}
	return out;
}

const report = { book: basename(bookFile), runs: [] };
const first = await newPage();
report.importMs = await loadBook(first.page);
const info = await S(first.page, () => ({
	sections: window.__spike.sectionCount(),
	...window.__spike.info(),
}));
report.modelMs = info.modelMs;
report.words = info.words;
const words = JSON.parse(
	await first.page.evaluate(() => window.__spike.exportBook()),
).content.split(/\s+/).length;
await first.close();
report.sections = info.sections;
report.approxWords = words;

for (const rate of [1, 4]) {
	for (const mode of ["scroll", "page"]) {
		const p = await newPage();
		try {
			await loadBook(p.page);
			await p.cdp.send("Emulation.setCPUThrottlingRate", { rate });
			const startWord = await S(p.page, () =>
				window.__spike.sectionStart(Math.floor(window.__spike.sectionCount() * 0.4)),
			);
			const r = await scenarios(p.page, p.cdp, mode, startWord + 37);
			const thresholds = verdicts(rate, r.metrics);
			report.runs.push({ rate, mode, ...r, thresholds });
			console.log(
				rate,
				mode,
				JSON.stringify(r.metrics),
				r.results.filter((x) => !x.ok).map((x) => x.name),
				Object.entries(thresholds)
					.filter(([, v]) => !v.ok)
					.map(([k]) => k),
			);
		} finally {
			await p.close();
		}
	}
}
const lowFps = await lowFrameRate(37);
report.lowFps = lowFps;
console.log("1fps", lowFps.map((x) => `${x.name}:${x.ok}`).join(" "));
writeFileSync(outFile, JSON.stringify(report, null, 2));
const failed =
	report.runs.some(
		(r) => r.results.some((x) => !x.ok) || Object.values(r.thresholds).some((v) => !v.ok),
	) || lowFps.some((x) => !x.ok);
if (failed) process.exitCode = 1;
