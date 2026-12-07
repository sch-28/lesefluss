import { setPositionLayout } from "../../services/telemetry/position-counts";
import {
	reportEnrichmentMismatch,
	reportRestoreOff,
	reportSectionOpen,
	watchLongTasksDuringScroll,
} from "../../services/telemetry/reader-events";
import type { ReaderLayout } from "../layouts/layout";
import type { ReaderSession } from "./reader-session";

const SCROLLING_MS = 250;
const mismatchReported = new WeakSet<ReaderSession>();

/** How many words `word` lies outside `[start, end)`; 0 on screen. */
export function wordsOff(word: number, { start, end }: { start: number; end: number }): number {
	if (word < start) return start - word;
	return word >= end ? word - end + 1 : 0;
}

/**
 * The diagnostics of one laid-out view: once it painted, how long it took and
 * whether the kept word is on screen; long tasks while it scrolls. Returns the stop.
 */
export function watchReaderView(
	host: HTMLElement,
	layout: ReaderLayout,
	session: ReaderSession,
	mode: "scroll" | "page",
	now: () => number = () => performance.now(),
): () => void {
	const openedAt = now();
	setPositionLayout(mode === "page" ? "pages" : "scroll");
	const { model } = session.renderer;
	if (model.markupRejected && !mismatchReported.has(session)) {
		mismatchReported.add(session);
		reportEnrichmentMismatch(model.text.length, model.sections.length);
	}
	let lastScroll = Number.NEGATIVE_INFINITY;
	const onScroll = () => {
		lastScroll = now();
	};
	host.addEventListener("scroll", onScroll, { capture: true, passive: true });
	const stopLongTasks = watchLongTasksDuringScroll(() => now() - lastScroll < SCROLLING_MS);
	const check = () => {
		const span = layout.visibleWords();
		if (!span) return;
		reportSectionOpen(now() - openedAt, span.end - span.start);
		const { controller } = session;
		const kept = controller.kept().word;
		if (controller.browseAnchor() || kept >= model.wordChars.length) return;
		const off = wordsOff(kept, span);
		if (off > 0) reportRestoreOff(off, mode);
	};
	let frame = requestAnimationFrame(() => {
		frame = requestAnimationFrame(() => {
			frame = 0;
			check();
		});
	});
	return () => {
		cancelAnimationFrame(frame);
		host.removeEventListener("scroll", onScroll, { capture: true });
		stopLongTasks();
	};
}
