import { REAL_SITTING_MS } from "@lesefluss/core";

/**
 * A sitting's whole minutes as every total counts them: cut down per sitting, and none
 * for one under the one-minute bar, as the period totals' query does.
 */
export function sittingMinutes(durationMs: number): number {
	return durationMs >= REAL_SITTING_MS ? Math.floor(durationMs / 60_000) : 0;
}

/**
 * Today's whole reading minutes over every book. `periodMinutes` is today's period total;
 * `sittingMs` is a sitting whose last write may not have landed in it yet.
 */
export function todayMinutes(periodMinutes: number, sittingMs = 0): number {
	return Math.max(periodMinutes, sittingMinutes(sittingMs));
}
