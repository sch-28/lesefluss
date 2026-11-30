import { nearestFirst } from "./layout/plan";
import { type PageFailReason, pageFailReasonOf } from "./page-fail";
import type { DrawnPage, PageRenderer, PageSize } from "./page-renderer";

/** Pages either side of the current one kept drawn; three bitmaps alive at most. */
export const KEEP_RADIUS = 1;
/** Neighbours wait this long, so fast turns spend no work on pages flown past. */
export const NEIGHBOUR_DELAY_MS = 150;

export type PageState =
	| { status: "drawn"; page: DrawnPage }
	| { status: "failed"; reason: PageFailReason }
	| { status: "pending" };

type Job = { index: number; scale: number | null; abort: AbortController };

const isUsable = (scale: number) => scale > 0 && Number.isFinite(scale);
const ignoreFail = (_reason: PageFailReason) => {};

/**
 * Draws one page at a time, the current one first, each measured before its
 * scale is chosen. A new `show` aborts any draw but the current page's while
 * that one waits, and frees every bitmap outside its window, so a burst of
 * turns leaves only the target and its neighbours alive.
 */
export function createRenderScheduler(
	renderer: Pick<PageRenderer, "draw" | "measure" | "size" | "pageCount">,
	onChange: () => void,
	{ delayMs = NEIGHBOUR_DELAY_MS, keepRadius = KEEP_RADIUS, onFail = ignoreFail } = {},
) {
	const drawn = new Map<number, DrawnPage>();
	const failed = new Map<number, PageFailReason>();
	let running: Job | null = null;
	let wanted: {
		order: number[];
		visible: number;
		scaleFor: (size: PageSize, index: number) => number;
	} | null = null;
	let neighboursAt = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let closed = false;

	const scaleOf = (index: number) => {
		const size = renderer.size(index);
		return size && wanted ? wanted.scaleFor(size, index) : null;
	};
	const needsWork = (index: number) => {
		if (failed.has(index)) return false;
		const page = drawn.get(index);
		if (page?.anyScale) return false;
		const scale = scaleOf(index);
		return scale === null || page?.scale !== scale;
	};

	const nextJob = (): number | null => {
		if (!wanted) return null;
		const ready = Date.now() >= neighboursAt;
		for (const [i, index] of wanted.order.entries()) {
			if (i >= wanted.visible && !ready) return null;
			if (needsWork(index)) return index;
		}
		return null;
	};

	const fail = (job: Job, reason: PageFailReason = "page") => {
		if (running === job) running = null;
		if (!job.abort.signal.aborted && !closed) {
			failed.set(job.index, reason);
			onFail(reason);
			onChange();
		}
		pump();
	};

	const run = (job: Job, scale: number) => {
		job.scale = scale;
		renderer.draw(job.index, scale, job.abort.signal).then(
			(page) => {
				if (running === job) running = null;
				if (job.abort.signal.aborted || closed) page.release();
				else {
					drawn.get(job.index)?.release();
					drawn.set(job.index, page);
					onChange();
				}
				pump();
			},
			(err) => fail(job, pageFailReasonOf(err)),
		);
	};

	const pump = () => {
		if (closed || running || !wanted) return;
		const index = nextJob();
		if (index === null) {
			const waiting = Date.now() < neighboursAt;
			if (waiting && !timer)
				timer = setTimeout(() => {
					timer = null;
					pump();
				}, neighboursAt - Date.now());
			return;
		}
		const job: Job = { index, scale: null, abort: new AbortController() };
		running = job;
		const known = scaleOf(index);
		if (known !== null) {
			if (isUsable(known)) run(job, known);
			else queueMicrotask(() => fail(job));
			return;
		}
		renderer.measure(index).then(
			() => {
				if (job.abort.signal.aborted || closed) return;
				onChange();
				const scale = scaleOf(index);
				if (scale !== null && isUsable(scale)) run(job, scale);
				else fail(job);
			},
			(err) => fail(job, pageFailReasonOf(err)),
		);
	};

	/**
	 * Keeps the `visible` pages, drawn first and at once, and the pages `around`
	 * them, drawn after the delay; everything else is freed.
	 */
	const showPages = (
		visible: readonly number[],
		around: readonly number[],
		scaleFor: (size: PageSize, index: number) => number,
	): void => {
		const order = [...visible, ...around.filter((index) => !visible.includes(index))];
		const keep = new Set(order);
		const neighboursDue =
			!wanted ||
			wanted.visible !== visible.length ||
			visible.some((index, i) => wanted?.order[i] !== index);
		wanted = { order, visible: visible.length, scaleFor };
		if (neighboursDue) neighboursAt = Date.now() + delayMs;
		if (running) {
			const isStale =
				!keep.has(running.index) ||
				(!visible.includes(running.index) && visible.some(needsWork)) ||
				(running.scale !== null && running.scale !== scaleOf(running.index));
			if (isStale) {
				running.abort.abort();
				running = null;
			}
		}
		let freed = false;
		for (const [index, page] of drawn) {
			if (keep.has(index)) continue;
			page.release();
			drawn.delete(index);
			freed = true;
		}
		for (const index of failed.keys()) if (!keep.has(index)) failed.delete(index);
		if (freed) onChange();
		pump();
	};

	return {
		showPages,
		/** Keeps `current` and its neighbours, `radius` either side, each drawn at `scaleFor(its size)`. */
		show(current: number, scaleFor: (size: PageSize) => number, radius = keepRadius) {
			const [, ...around] = nearestFirst(current, renderer.pageCount, radius);
			showPages([current], around, scaleFor);
		},
		state(index: number): PageState {
			const page = drawn.get(index);
			if (page) return { status: "drawn", page };
			const reason = failed.get(index);
			return reason ? { status: "failed", reason } : { status: "pending" };
		},
		retry(index: number) {
			failed.delete(index);
			onChange();
			pump();
		},
		close() {
			closed = true;
			if (timer) clearTimeout(timer);
			running?.abort.abort();
			running = null;
			for (const page of drawn.values()) page.release();
			drawn.clear();
		},
	};
}

export type RenderScheduler = ReturnType<typeof createRenderScheduler>;
