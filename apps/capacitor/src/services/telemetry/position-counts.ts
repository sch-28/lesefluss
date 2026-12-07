import { isTelemetryEnabled, reportEvent } from "./index";

export const POSITION_COUNTS_EVENT = "reader_position_counts";

/** `resize` covers the keyboard, `relayout` late content and fonts; `foreignFar` is the far foreign scroll the reader saves or browses to. */
export type PositionCause =
	| "resize"
	| "relayout"
	| "nearForeign"
	| "endOfBook"
	| "voice"
	| "foreignFar"
	| "offeredSync"
	| "offeredDevice"
	| "takenSync"
	| "takenDevice"
	| "staleSave"
	| "reopenOff";

export type PositionLayout = "scroll" | "pages" | "page-book";

type Counts = Partial<Record<PositionLayout, Partial<Record<PositionCause, number>>>>;

/** Each flush shares the launch's event cap with the failure events, so the batches get their own. */
const BATCHES_PER_LAUNCH = 10;
let batchesSent = 0;
let layout: PositionLayout = "scroll";
let counts: Counts = {};

// None of these throw: a count or a flush must never reach the reading or the saving that calls it.

export function setPositionLayout(next: PositionLayout): void {
	layout = next;
}

export function countPosition(cause: PositionCause): void {
	try {
		const ofLayout = counts[layout] ?? {};
		ofLayout[cause] = (ofLayout[cause] ?? 0) + 1;
		counts[layout] = ofLayout;
	} catch {}
}

/** Counts `write`'s outcome when the database refused it as older than its row; returns `write`. */
export function countStaleSave<W extends { outcome: Promise<{ kind: string }> }>(write: W): W {
	try {
		write.outcome.then(
			(outcome) => outcome.kind === "stale" && countPosition("staleSave"),
			() => {},
		);
	} catch {}
	return write;
}

/** Sends the counts so far as one event; kept for the next flush while the throttle holds it back. */
export function flushPositionCounts(): void {
	try {
		if (Object.keys(counts).length === 0) return;
		if (!isTelemetryEnabled() || batchesSent >= BATCHES_PER_LAUNCH) {
			counts = {};
			return;
		}
		// The send reads the object after an await: replace it, never clear it in place.
		if (reportEvent(POSITION_COUNTS_EVENT, { extra: counts })) {
			batchesSent++;
			counts = {};
		}
	} catch {}
}

export function _resetPositionCountsForTests(): void {
	batchesSent = 0;
	layout = "scroll";
	counts = {};
}
