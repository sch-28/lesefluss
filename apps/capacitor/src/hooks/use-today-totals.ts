import { queryHooks } from "../services/db/hooks";
import { startOfLocalDay } from "../utils/date-utils";

const DAY_MS = 86_400_000;

/** Today's period totals, the source of `todayMinutes`; `now` picks the local day. */
export function useTodayTotals(now: number) {
	const dayStart = startOfLocalDay(now);
	return queryHooks.useStatsPeriodTotals(dayStart, dayStart + DAY_MS);
}
