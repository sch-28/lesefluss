import { describe, expect, it } from "vitest";
import { todayMinutes } from "../today-minutes";

const MIN = 60_000;

describe("todayMinutes", () => {
	it("is today's period total over every book", () => {
		expect(todayMinutes(52)).toBe(52);
		expect(todayMinutes(52, 34 * MIN)).toBe(52);
	});

	it("counts whole minutes of a sitting down, as Sessions shows them", () => {
		expect(todayMinutes(0, 106_000)).toBe(1);
	});

	it("counts the sitting before its write reaches today's totals", () => {
		expect(todayMinutes(10, 34 * MIN)).toBe(34);
	});
});
