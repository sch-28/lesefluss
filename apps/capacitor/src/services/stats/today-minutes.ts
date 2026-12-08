import { REAL_SITTING_MS, sittingMinutes as roundedMinutes } from "@lesefluss/core";

/** A sitting's minutes as every total counts them, and none under the one-minute bar. */
export function sittingMinutes(durationMs: number): number {
	return durationMs >= REAL_SITTING_MS ? roundedMinutes(durationMs) : 0;
}

/**
 * Today's whole reading minutes over every book. `periodMinutes` is today's period total;
 * `sittingMs` is a sitting whose last write may not have landed in it yet.
 */
export function todayMinutes(periodMinutes: number, sittingMs = 0): number {
	return Math.max(periodMinutes, sittingMinutes(sittingMs));
}
