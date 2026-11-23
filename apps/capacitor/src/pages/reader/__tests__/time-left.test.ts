import { DEFAULT_SETTINGS, timeLeftWpm } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import type { Settings } from "../../../services/db/schema";
import { minutesLeft, readingTimeWpm } from "../time-left";

const chapters = [{ startWord: 0 }, { startWord: 1000 }, { startWord: 4000 }];

describe("time left", () => {
	it("is the book's unread words and the chapter's unread share at the pace", () => {
		expect(minutesLeft(2500, 10_000, chapters, 1, 250)).toEqual({ book: 30, chapter: 6 });
	});

	it("runs the last chapter to the book's end and gives no chapter time without chapters", () => {
		expect(minutesLeft(7000, 10_000, chapters, 2, 300).chapter).toBe(10);
		expect(minutesLeft(5000, 10_000, [], -1, 250)).toEqual({ book: 20, chapter: null });
	});

	it("is nothing for an empty book", () => {
		expect(minutesLeft(0, 0, [], -1, 250).book).toBe(0);
	});

	it("has no pace while the reading time is turned off, and RSVP's follows the dial", () => {
		const settings = (over: Partial<Settings>) => ({ ...over }) as Settings;
		expect(
			readingTimeWpm(settings({ showReadingTime: false }), undefined, "b", "scroll"),
		).toBeNull();
		expect(readingTimeWpm(settings({ wpm: 420 }), undefined, "b", "rsvp")).toBe(
			timeLeftWpm(undefined, "b", "rsvp", 420),
		);
		expect(readingTimeWpm(undefined, undefined, "b", "rsvp")).toBe(
			timeLeftWpm(undefined, "b", "rsvp", DEFAULT_SETTINGS.WPM),
		);
	});
});
