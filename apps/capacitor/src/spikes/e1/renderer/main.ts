import { blobToRawInput, runImportPipeline } from "@lesefluss/book-import";
import { WordIndex } from "@lesefluss/core";
import { type BookModel, buildBookModel } from "./book-model";
import type { Layout } from "./layout";
import { createPageLayout, type PageLayout } from "./page-layout";
import {
	createPositionController,
	type PositionController,
	type SaveSource,
} from "./position-controller";
import { createScrollLayout } from "./scroll-layout";

type ViewMode = "scroll" | "page";
type Save = { word: number; source: SaveSource; t: number };

const host = document.getElementById("reader") as HTMLElement;
const fileInput = document.getElementById("file") as HTMLInputElement;

let model: BookModel | null = null;
let stored: { content: string; chapterStartChars: number[] } | null = null;
let controller: PositionController | null = null;
let layout: Layout | null = null;
let mode: ViewMode | "rsvp" = "scroll";
const saves: Save[] = [];
const turnLatencies: number[] = [];
const longTasks: number[] = [];
let frames: number[] | null = null;
let loadInfo: Awaited<ReturnType<typeof load>> | null = null;
/** What the DB row holds: the opening word until the first save. */
let openedAt = 0;

new PerformanceObserver((list) => {
	for (const e of list.getEntries()) longTasks.push(e.duration);
}).observe({ type: "longtask", buffered: false });

const afterPaint = () =>
	new Promise<number>((resolve) =>
		requestAnimationFrame(() => {
			const ch = new MessageChannel();
			ch.port1.onmessage = () => resolve(performance.now());
			ch.port2.postMessage(0);
		}),
	);

async function loadPdfjs() {
	const mod = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const { default: Worker } = await import("pdfjs-dist/legacy/build/pdf.worker.mjs?worker");
	mod.GlobalWorkerOptions.workerPort = new Worker();
	return mod;
}

async function load(file: File) {
	if (file.name.endsWith(".json")) {
		stored = JSON.parse(await file.text());
	} else {
		const payload = await runImportPipeline(await blobToRawInput(file, file.name), { loadPdfjs });
		const index = WordIndex.build(payload.content);
		stored = {
			content: payload.content,
			chapterStartChars: (payload.chapters ?? []).map((c) =>
				index.charOf(index.wordAtOrAfter(c.startByte)),
			),
		};
	}
	if (!stored) throw new Error("no book");
	const t0 = performance.now();
	model = buildBookModel(stored.content, stored.chapterStartChars);
	controller = null;
	return {
		words: model.wordCount,
		sections: model.sections.length,
		chars: model.content.length,
		modelMs: performance.now() - t0,
	};
}

function mountView(m: ViewMode): Layout {
	if (!model || !controller) throw new Error("open first");
	return m === "scroll"
		? createScrollLayout(model, controller, host)
		: createPageLayout(model, controller, host);
}

function savedWord(): number {
	return saves.length ? saves[saves.length - 1].word : openedAt;
}

function newController(word: number): PositionController {
	if (!model) throw new Error("load first");
	openedAt = word;
	return createPositionController({
		word,
		wordCount: model.wordCount,
		save: (w, source) => saves.push({ word: w, source, t: performance.now() }),
	});
}

function step(owner: "voice" | "rsvp", n: number, ms: number): Promise<number> {
	const pc = controller;
	if (!pc) throw new Error("open first");
	pc.take(owner);
	return new Promise((resolve) => {
		let left = n;
		const timer = setInterval(() => {
			const next = pc.word() + 1;
			if (left-- <= 0 || !pc.navigate(next, owner, owner)) {
				clearInterval(timer);
				resolve(pc.word());
				return;
			}
			if (owner === "voice") layout?.follow(next);
		}, ms);
	});
}

window.addEventListener("keydown", (e) => {
	if (mode !== "page" || !layout) return;
	if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
	const at = e.timeStamp;
	(layout as PageLayout).turn(e.key === "ArrowRight" ? 1 : -1);
	void afterPaint().then((t) => turnLatencies.push(t - at));
});

const spike = {
	load,
	exportBook: () => JSON.stringify(stored),
	info: () => loadInfo,
	/** Opens the book at `word` as if the DB row held it; returns ms until the word is painted. */
	async open(m: ViewMode, word: number) {
		if (!model) throw new Error("load first");
		layout?.destroy();
		saves.length = 0;
		controller = newController(word);
		mode = m;
		const t0 = performance.now();
		layout = mountView(m);
		return (await afterPaint()) - t0;
	},
	/**
	 * Navigation away and back where the router mounts the view twice; the old
	 * reader seeded the second mount from a stale `book.position`. Each mount
	 * resumes with the stale DB word as its seed: a live controller keeps its
	 * word, only a missing one starts from the seed.
	 */
	async remount(staleSeed: number) {
		if (mode === "rsvp") throw new Error("view mode only");
		layout?.destroy();
		const resume = () => {
			controller ??= newController(staleSeed);
			return mountView(mode as ViewMode);
		};
		const first = resume();
		const second = resume();
		first.destroy();
		layout = second;
		await afterPaint();
	},
	async setFont(px: number) {
		host.style.fontSize = `${px}px`;
		const t0 = performance.now();
		layout?.relayout();
		return (await afterPaint()) - t0;
	},
	toRsvp() {
		layout?.destroy();
		layout = null;
		mode = "rsvp";
		controller?.take("rsvp");
	},
	async toView(m: ViewMode) {
		controller?.take("view");
		mode = m;
		layout = mountView(m);
		await afterPaint();
	},
	rsvp: (n: number, ms: number) => step("rsvp", n, ms),
	async voice(n: number, ms: number) {
		const last = await step("voice", n, ms);
		controller?.take("view");
		return last;
	},
	turn: (dir: 1 | -1) => (layout as PageLayout).turn(dir),
	page: () => (layout as PageLayout).page(),
	saved: () => savedWord(),
	saves: () => saves.slice(),
	word: () => controller?.word() ?? null,
	firstVisible: () => layout?.firstVisibleWord() ?? null,
	isVisible: (w: number) => layout?.isVisible(w) ?? false,
	mounted: () => layout?.mountedSections() ?? 0,
	wordOffset: (w: number) => layout?.wordOffset?.(w) ?? null,
	idleShifts: () => layout?.idleShifts?.() ?? [],
	fontSize: () => Number.parseFloat(getComputedStyle(host).fontSize),
	nextScrollEnd(timeoutMs: number) {
		const el = host.querySelector(".spike-scroll");
		return new Promise<boolean>((resolve) => {
			const timer = setTimeout(() => resolve(false), timeoutMs);
			el?.addEventListener(
				"scrollend",
				() => {
					clearTimeout(timer);
					resolve(true);
				},
				{ once: true },
			);
		});
	},
	sectionCount: () => model?.sections.length ?? 0,
	sectionStart: (i: number) => model?.sections[i]?.startWord ?? null,
	scroller: () => (host.querySelector(".spike-scroll") ? ".spike-scroll" : null),
	startFrames() {
		frames = [];
		longTasks.length = 0;
		let last = performance.now();
		const tick = (t: number) => {
			if (!frames) return;
			frames.push(t - last);
			last = t;
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	},
	stopFrames() {
		const out = { frames: frames ?? [], longTasks: longTasks.slice() };
		frames = null;
		return out;
	},
	turnLatencies: () => turnLatencies.splice(0),
};

declare global {
	interface Window {
		__spike: typeof spike;
	}
}
window.__spike = spike;

fileInput.addEventListener("change", () => {
	const file = fileInput.files?.[0];
	if (!file) return;
	void load(file).then((info) => {
		loadInfo = info;
		document.title = `loaded ${info.words}`;
	});
});
