import { describe, expect, it } from "vitest";
import { selectedStatTiles } from "../selected-stat-tiles";

describe("selectedStatTiles", () => {
	it("shows only the stats present, labelled by period", () => {
		expect(selectedStatTiles({ period: "year", booksFinished: 4 })).toEqual([
			{ label: "Finished this year", value: "4" },
		]);
		const all = selectedStatTiles({
			period: "all",
			booksFinished: 12,
			readingSpeedWpm: 250,
			currentStreakDays: 3,
		});
		expect(all.map((t) => t.label)).toEqual(["Books finished", "Reading speed", "Day streak"]);
		expect(all[1]?.value).toBe("250 wpm");
	});

	it("is empty when nothing is selected", () => {
		expect(selectedStatTiles({ period: "year" })).toEqual([]);
	});
});
