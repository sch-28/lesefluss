/**
 * Today's whole reading minutes over every book. `periodMinutes` is today's period total;
 * `sittingMs` is a sitting whose last write may not have landed in it yet.
 */
export function todayMinutes(periodMinutes: number, sittingMs = 0): number {
	return Math.max(periodMinutes, Math.floor(sittingMs / 60_000));
}
