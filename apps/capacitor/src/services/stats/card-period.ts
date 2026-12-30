import { formatMonth } from "@/utils/date-utils";
/** The stats card's periods; separate from the page's trend windows, which stay rolling. */
export const CARD_PERIODS = ["month", "year", "all"] as const;
export type CardPeriod = (typeof CARD_PERIODS)[number];

export const CARD_PERIOD_LABELS: Record<CardPeriod, string> = {
	month: "This month",
	year: "This year",
	all: "All time",
};

/** Device-local calendar boundaries; `new Date(y, m, 1)` lands on local midnight across DST. */
export function cardPeriodWindow(period: CardPeriod, now: number): { start: number; end: number } {
	const d = new Date(now);
	switch (period) {
		case "month":
			return { start: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), end: now };
		case "year":
			return { start: new Date(d.getFullYear(), 0, 1).getTime(), end: now };
		default:
			return { start: 0, end: now };
	}
}

/** The kicker's period: "December 2026", "2026" or "All time". */
export function cardPeriodTitle(period: CardPeriod, now: number): string {
	if (period === "month") return formatMonth(now, { month: "long", year: "numeric" });
	if (period === "year") return String(new Date(now).getFullYear());
	return "All time";
}
