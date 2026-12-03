import { createDrawLanes, type Job, lanesFor } from "./draw-lanes";
import { nearestFirst } from "./layout/plan";
import { type PageFailReason, pageFailReasonOf } from "./page-fail";
import type { DrawnPage, PageRenderer, PageSize } from "./page-renderer";

/** Pages either side of the current one kept drawn; three bitmaps alive at most. */
const KEEP_RADIUS = 1;
/** Neighbours wait this long, so fast turns spend no work on pages flown past. */
export const NEIGHBOUR_DELAY_MS = 150;

export type PageState =
	| { status: "drawn"; page: DrawnPage }
	| { status: "failed"; reason: PageFailReason }
	| { status: "pending" };

const isUsable = (scale: number) => scale > 0 && Number.isFinite(scale);
const ignoreFail = (_reason: PageFailReason) => {};

/**
 * Draws up to the renderer's `drawsAtOnce` pages at once, the current ones first, each
 * measured before its scale is chosen. A new `show` aborts the draws outside its window
 * and frees every bitmap there, so a burst of turns leaves only its pages alive.
 */
export function createRenderScheduler(
	renderer: Pick<PageRenderer, "draw" | "measure" | "size" | "pageCount" | "drawsAtOnce">,
	onChange: () => void,
	{ delayMs = NEIGHBOUR_DELAY_MS, onFail = ignoreFail } = {},
) {
	const drawn = new Map<number, DrawnPage>();
	const failed = new Map<number, PageFailReason>();
	const running = createDrawLanes();
	let wanted: {
		order: number[];
		visible: number;
		scaleFor: (size: PageSize, index: number) => number;
		lanes: number;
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

	const isStale = (job: Job) => job.scale !== null && job.scale !== scaleOf(job.index);

	const nextJob = (): number | null => {
		if (!wanted) return null;
		// Decoders share the device's cores: the page in front draws alone, nothing slows it down.
		if (running.has(wanted.order[0])) return null;
		const ready = Date.now() >= neighboursAt;
		for (const [i, index] of wanted.order.entries()) {
			if (i >= wanted.visible && !ready) return null;
			if (!running.has(index) && needsWork(index)) return index;
		}
		return null;
	};

	const fail = (job: Job, reason: PageFailReason = "page") => {
		running.ended(job);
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
				running.ended(job);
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

	const start = (index: number) => {
		const job = running.start(index);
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

	const pump = () => {
		if (closed || !wanted) return;
		while (running.busy < wanted.lanes) {
			const index = nextJob();
			if (index === null) break;
			start(index);
		}
		if (running.busy < wanted.lanes && Date.now() < neighboursAt && !timer)
			timer = setTimeout(() => {
				timer = null;
				pump();
			}, neighboursAt - Date.now());
	};

	/**
	 * Keeps the `visible` pages, drawn first and at once, and the pages `around`
	 * them, drawn after the delay; everything else is freed. `maxDraws` lowers how
	 * many draw at once, for a screen that moves on before they would finish.
	 */
	const showPages = (
		visible: readonly number[],
		around: readonly number[],
		scaleFor: (size: PageSize, index: number) => number,
		maxDraws = Number.POSITIVE_INFINITY,
	): void => {
		const order = [...visible, ...around.filter((index) => !visible.includes(index))];
		const keep = new Set(order);
		const neighboursDue =
			!wanted ||
			wanted.visible !== visible.length ||
			visible.some((index, i) => wanted?.order[i] !== index);
		const lanes = lanesFor(Math.min(renderer.drawsAtOnce ?? 1, maxDraws));
		wanted = { order, visible: visible.length, scaleFor, lanes };
		if (neighboursDue) neighboursAt = Date.now() + delayMs;
		const waiting = visible.filter((index) => !running.has(index) && needsWork(index)).length;
		running.yieldTo(order, visible.length, waiting, wanted.lanes, isStale);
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
		show(current: number, scaleFor: (size: PageSize) => number, radius = KEEP_RADIUS) {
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
			running.close();
			for (const page of drawn.values()) page.release();
			drawn.clear();
		},
	};
}

export type RenderScheduler = ReturnType<typeof createRenderScheduler>;
