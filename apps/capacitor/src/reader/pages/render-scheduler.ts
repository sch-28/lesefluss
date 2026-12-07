import { createDrawLanes, type Job, lanesFor } from "./draw-lanes";
import { drawsSameAt, releaseOnceDetached } from "./drawn-page";
import { nearestFirst } from "./layout/plan";
import { type PageFailReason, pageFailReasonOf } from "./page-fail";
import type { DrawnPage, PageRenderer, PageSize } from "./page-renderer";

/** Pages either side of the current one kept drawn. */
const KEEP_RADIUS = 1;
/** Pages that left the window stay drawn, the oldest freed first, so turning back shows them at once. */
const RECENT_KEPT = 2;
/** Neighbours wait this long, so fast turns spend no work on pages flown past. */
export const NEIGHBOUR_DELAY_MS = 150;

export type PageState =
	| { status: "drawn"; page: DrawnPage }
	| { status: "failed"; reason: PageFailReason }
	| { status: "pending" };

const isUsable = (scale: number) => scale > 0 && Number.isFinite(scale);

/**
 * Draws up to the renderer's `drawsAtOnce` pages at once, the current ones first, each
 * measured before its scale is chosen. A new `show` aborts the draws outside its window
 * and frees every page there but the two that left last.
 */
export function createRenderScheduler(
	renderer: Pick<PageRenderer, "draw" | "measure" | "size" | "pageCount" | "drawsAtOnce">,
	onChange: () => void,
	{ delayMs = NEIGHBOUR_DELAY_MS, onFail = (_reason: PageFailReason) => {} } = {},
) {
	const drawn = new Map<number, DrawnPage>();
	const failed = new Map<number, PageFailReason>();
	const running = createDrawLanes();
	let wanted: {
		order: number[];
		visible: number;
		scaleFor: (size: PageSize, index: number) => number;
	} | null = null;
	const lanes = lanesFor(renderer.drawsAtOnce ?? 1);
	let neighboursAt = 0;
	let travel: 1 | -1 = 1;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let closed = false;
	const recent = new Set<number>();
	const scaleOf = (index: number) => {
		const size = renderer.size(index);
		return size && wanted ? wanted.scaleFor(size, index) : null;
	};
	const needsWork = (index: number) => {
		if (failed.has(index)) return false;
		const page = drawn.get(index);
		const scale = scaleOf(index);
		return !page || (scale === null ? !page.anyScale : !drawsSameAt(page, scale));
	};

	const isShown = (index: number) => !!wanted?.order.slice(0, wanted.visible).includes(index);
	// A blank page in view keeps its draw at the old scale: a page now beats a sharper one later.
	const isStale = ({ index, scale }: Job) =>
		scale !== null && scale !== scaleOf(index) && (drawn.has(index) || !isShown(index));

	const nextJob = (): number | null => {
		if (!wanted) return null;
		// Decoders share the device's cores: no neighbour slows down the page in front.
		const ready = Date.now() >= neighboursAt && !running.has(wanted.order[0]);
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
					const replaced = drawn.get(job.index);
					drawn.set(job.index, page);
					onChange();
					if (replaced) releaseOnceDetached(replaced);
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
		renderer.measure(index, job.abort.signal).then(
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
		while (running.busy < lanes) {
			const index = nextJob();
			if (index === null) break;
			start(index);
		}
		if (running.busy < lanes && Date.now() < neighboursAt && !timer)
			timer = setTimeout(() => {
				timer = null;
				pump();
			}, neighboursAt - Date.now());
	};

	/** Keeps the `visible` pages, drawn at once, and those `around`, after the delay and ahead first. */
	const showPages = (
		visible: readonly number[],
		around: readonly number[],
		scaleFor: (size: PageSize, index: number) => number,
	): void => {
		if (wanted && visible[0] !== wanted.order[0]) travel = visible[0] < wanted.order[0] ? -1 : 1;
		const isAhead = (index: number) => +((index - visible[0]) * travel > 0);
		const aheadFirst = (a: number, b: number) => isAhead(b) - isAhead(a);
		const order = [...visible, ...around.filter((i) => !visible.includes(i)).sort(aheadFirst)];
		const keep = new Set(order);
		const neighboursDue =
			!wanted ||
			wanted.visible !== visible.length ||
			visible.some((index, i) => wanted?.order[i] !== index);
		wanted = { order, visible: visible.length, scaleFor };
		if (neighboursDue) neighboursAt = Date.now() + delayMs;
		const waiting = visible.filter((index) => !running.has(index) && needsWork(index)).length;
		running.yieldTo(order, visible.length, waiting, lanes, isStale);
		for (const index of drawn.keys()) recent[keep.has(index) ? "delete" : "add"](index);
		const left = [...recent].slice(0, -RECENT_KEPT);
		for (const index of left) {
			drawn.get(index)?.release();
			drawn.delete(index);
			recent.delete(index);
		}
		for (const index of failed.keys()) if (!keep.has(index)) failed.delete(index);
		if (left.length > 0) onChange();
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
			recent.clear();
		},
	};
}

export type RenderScheduler = ReturnType<typeof createRenderScheduler>;
