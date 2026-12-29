import { type ChangelogEntry, changelog } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { whatsNewLayout } from "../whats-new-layout";

const entry = (title: string, date: string, highlight?: boolean): ChangelogEntry => ({
	title,
	date,
	tags: ["App"],
	changes: [`${title} change`],
	...(highlight && { highlight }),
});

const titles = (entries: ChangelogEntry[]) => entries.map((e) => e.title);

describe("whatsNewLayout", () => {
	it("tiles the newest release's highlights and puts the rest under Also new", () => {
		const layout = whatsNewLayout([
			entry("A", "2026-11-15", true),
			entry("B", "2026-11-15"),
			entry("C", "2026-11-15", true),
		]);
		expect(titles(layout.tiles)).toEqual(["A", "C"]);
		expect(titles(layout.alsoNew)).toEqual(["B"]);
		expect(layout.newestDate).toBe("2026-11-15");
	});

	it("caps the tiles at three, the other highlights go to Also new", () => {
		const layout = whatsNewLayout(["A", "B", "C", "D"].map((t) => entry(t, "2026-11-15", true)));
		expect(titles(layout.tiles)).toEqual(["A", "B", "C"]);
		expect(titles(layout.alsoNew)).toEqual(["D"]);
	});

	it("tiles the first three entries when none is highlighted", () => {
		const layout = whatsNewLayout(["A", "B", "C", "D"].map((t) => entry(t, "2026-11-15")));
		expect(titles(layout.tiles)).toEqual(["A", "B", "C"]);
		expect(titles(layout.alsoNew)).toEqual(["D"]);
	});

	it("tiles the highlights of skipped releases too, newest first", () => {
		const layout = whatsNewLayout([
			entry("New", "2026-11-15", true),
			entry("Old highlight", "2026-10-29", true),
			entry("Old", "2026-10-29"),
		]);
		expect(titles(layout.tiles)).toEqual(["New", "Old highlight"]);
		expect(titles(layout.alsoNew)).toEqual(["Old"]);
	});

	it("fills the tiles from older releases only up to three, newest first", () => {
		const layout = whatsNewLayout([
			entry("Fixes", "2026-12-09"),
			entry("Older A", "2026-12-07", true),
			entry("Newest", "2026-12-09", true),
			entry("Older B", "2026-12-07", true),
			entry("Oldest", "2026-11-01", true),
		]);
		expect(titles(layout.tiles)).toEqual(["Newest", "Older A", "Older B"]);
		expect(titles(layout.alsoNew)).toEqual(["Fixes", "Oldest"]);
	});

	it("is empty with no entries", () => {
		expect(whatsNewLayout([])).toEqual({ tiles: [], alsoNew: [], newestDate: null });
	});
});

it("the release with drawing on pages shows it as a tile (LESE-439.4 ac-4)", () => {
	const drawing = changelog.find((e) => e.title === "Drawing on pages");
	const release = changelog.filter((e) => e.date === drawing?.date);
	expect(whatsNewLayout(release).tiles).toContain(drawing);
	expect(drawing).toMatchObject({ tags: ["App"], icon: "pencil", summary: expect.any(String) });
});
