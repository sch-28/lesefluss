import { describe, expect, it } from "vitest";
import { nextScheduleChange, scheduledSide, scheduleTimerDelay } from "../schedule";

const at = (hour: number, minute = 0, day = 13) => new Date(2026, 11, day, hour, minute);

describe("scheduledSide", () => {
	it("is dark across midnight in an overnight window", () => {
		expect(scheduledSide(at(20, 59), "21:00", "07:00")).toBe("light");
		expect(scheduledSide(at(21), "21:00", "07:00")).toBe("dark");
		expect(scheduledSide(at(0, 30), "21:00", "07:00")).toBe("dark");
		expect(scheduledSide(at(6, 59), "21:00", "07:00")).toBe("dark");
		expect(scheduledSide(at(7), "21:00", "07:00")).toBe("light");
	});

	it("is dark inside a window within one day", () => {
		expect(scheduledSide(at(12), "13:00", "15:00")).toBe("light");
		expect(scheduledSide(at(14), "13:00", "15:00")).toBe("dark");
		expect(scheduledSide(at(15), "13:00", "15:00")).toBe("light");
	});

	it("has no dark window for equal or unreadable times", () => {
		expect(scheduledSide(at(22), "21:00", "21:00")).toBe("light");
		expect(scheduledSide(at(22), "late", "07:00")).toBe("light");
		expect(scheduledSide(at(22), "24:00", "07:00")).toBe("light");
	});
});

describe("nextScheduleChange", () => {
	it("finds the next set time today, else tomorrow", () => {
		expect(nextScheduleChange(at(12), "21:00", "07:00")).toEqual(at(21));
		expect(nextScheduleChange(at(22), "21:00", "07:00")).toEqual(at(7, 0, 14));
		expect(nextScheduleChange(at(12), "x", "y")).toBeNull();
	});

	it("waits until the change, bounded so a clock change is caught", () => {
		expect(scheduleTimerDelay(at(20, 59), "21:00", "07:00")).toBe(60_000);
		expect(scheduleTimerDelay(at(12), "21:00", "07:00")).toBe(15 * 60_000);
	});
});
