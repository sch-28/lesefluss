import { reportEvent } from "./index";
import { countPosition } from "./position-counts";

export { countPosition };

export const READER_EVENTS = {
	restoreOff: "reader_restore_off",
	saveDropped: "reader_save_dropped",
	enrichmentMismatch: "reader_enrichment_mismatch",
	longTaskDuringScroll: "reader_long_task_scroll",
	sectionOpen: "reader_section_open",
	foreignScroll: "reader_foreign_scroll",
	pageViewFailed: "page_view_failed",
} as const;

/**
 * Informational events share the per-launch telemetry cap, so they must never
 * crowd the budget events out; a cap per type keeps the frequent section open
 * from starving the other two.
 */
const INFO_PER_TYPE = 3;
const infoSent = new Map<string, number>();

function reportInfo(type: string, extra: Record<string, unknown>): void {
	const sent = infoSent.get(type) ?? 0;
	if (sent >= INFO_PER_TYPE) return;
	if (reportEvent(type, { extra })) infoSent.set(type, sent + 1);
}

/** The view settled after opening the book with the kept word `off` words outside the screen. */
export function reportRestoreOff(off: number, mode: "scroll" | "page"): void {
	countPosition("reopenOff");
	reportEvent(READER_EVENTS.restoreOff, { extra: { off, mode } });
}

/** A page view could not open its book or draw a page; only the reason goes out, nothing of the book. */
export function reportPageViewFailed(
	reason:
		| "too-large"
		| "encrypted"
		| "damaged"
		| "unreadable"
		| "device"
		| "keep-offline"
		| "storage"
		| "connection"
		| "page"
		| "no-size"
		| "not-image"
		| "no-canvas"
		| "missing",
): void {
	reportInfo(READER_EVENTS.pageViewFailed, { reason });
}

/** The reader closed with its newest save not in the database; it went to the pending entry instead. */
export function reportSaveDropped(source: string): void {
	reportEvent(READER_EVENTS.saveDropped, { extra: { source } });
}

/** The book has markup that does not fit its text, so the reader fell back to the old columns. */
export function reportEnrichmentMismatch(textLength: number, sections: number): void {
	reportInfo(READER_EVENTS.enrichmentMismatch, { textLength, sections });
}

/** A scroll no input or aim of the reader explains moved the view `vh` screens from its word (null: off the mounted text). */
export function reportForeignScroll(vh: number): void {
	countPosition("foreignFar");
	reportInfo(READER_EVENTS.foreignScroll, { vh: Math.round(vh * 10) / 10 });
}

export function reportSectionOpen(ms: number, words: number): void {
	reportInfo(READER_EVENTS.sectionOpen, { ms: Math.round(ms), words });
}

/**
 * Reports the first long task that runs while `isScrolling()`; returns the stop.
 * Once per call: one sample per view is enough to see a slow device.
 */
export function watchLongTasksDuringScroll(isScrolling: () => boolean): () => void {
	if (typeof PerformanceObserver === "undefined") return () => {};
	if (!PerformanceObserver.supportedEntryTypes?.includes("longtask")) return () => {};
	const observer = new PerformanceObserver((list) => {
		if (!isScrolling()) return;
		const longest = Math.max(...list.getEntries().map((entry) => entry.duration));
		observer.disconnect();
		reportInfo(READER_EVENTS.longTaskDuringScroll, { ms: Math.round(longest) });
	});
	observer.observe({ type: "longtask" });
	return () => observer.disconnect();
}
