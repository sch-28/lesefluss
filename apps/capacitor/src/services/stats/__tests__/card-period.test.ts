import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cardPeriodTitle, cardPeriodWindow } from "../card-period";

const ORIGINAL_TZ = process.env.TZ;

function useTimezone(tz: string) {
	beforeAll(() => {
		process.env.TZ = tz;
	});
	afterAll(() => {
		process.env.TZ = ORIGINAL_TZ;
	});
}

describe("cardPeriodWindow in Europe/Berlin", () => {
	useTimezone("Europe/Berlin");

	it("this month starts at local midnight on the 1st, across the spring DST change", () => {
		// 2026-03-29 is the change to CEST; the month began in CET (UTC+1).
		const now = Date.UTC(2026, 2, 30, 10);
		expect(cardPeriodWindow("month", now)).toEqual({ start: Date.UTC(2026, 1, 28, 23), end: now });
	});

	it("a month that begins after the change starts at 00:00 CEST", () => {
		const now = Date.UTC(2026, 3, 2, 10);
		expect(cardPeriodWindow("month", now).start).toBe(Date.UTC(2026, 2, 31, 22));
	});

	it("this year starts at local midnight on 1 January, even half an hour into it", () => {
		const now = Date.UTC(2026, 11, 31, 23, 30); // 00:30 on 2027-01-01 in Berlin
		expect(cardPeriodWindow("year", now).start).toBe(Date.UTC(2026, 11, 31, 23));
		expect(cardPeriodTitle("year", now)).toBe("2027");
	});

	it("the last minute of a month still belongs to it", () => {
		const now = Date.UTC(2026, 9, 31, 22, 59); // 23:59 on 31 Oct, CET after the autumn change
		expect(cardPeriodWindow("month", now).start).toBe(Date.UTC(2026, 8, 30, 22));
	});

	it("all time has no start", () => {
		expect(cardPeriodWindow("all", 5000)).toEqual({ start: 0, end: 5000 });
	});
});

describe("cardPeriodWindow in America/New_York", () => {
	useTimezone("America/New_York");

	it("this month after the autumn change starts at 00:00 EDT on the 1st", () => {
		// 2026-11-01 is itself the change day; midnight is still EDT (UTC-4).
		const now = Date.UTC(2026, 10, 15, 12);
		expect(cardPeriodWindow("month", now).start).toBe(Date.UTC(2026, 10, 1, 4));
	});
});
