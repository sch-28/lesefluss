import { describe, expect, it } from "vitest";
import { pickNowReading } from "../now-reading";

const book = (id: string, over: Partial<Parameters<typeof pickNowReading>[0][number]> = {}) => ({
	id,
	wordCount: 1000,
	wordPosition: 100,
	status: null,
	finishedAt: null,
	firstSittingAt: 1,
	seriesId: null,
	hideFromProfile: false,
	lastRead: 10,
	...over,
});

describe("pickNowReading", () => {
	it("takes the most recently read book on Reading", () => {
		expect(pickNowReading([book("a"), book("b", { lastRead: 20 })])?.id).toBe("b");
	});

	it("passes over a book only glanced at, which the reader's own shelf shows as Reading (LESE-335)", () => {
		const glanced = book("glanced", { firstSittingAt: null, lastRead: 99 });
		expect(pickNowReading([book("a"), glanced])?.id).toBe("a");
		expect(
			pickNowReading([glanced, book("set", { status: "reading", firstSittingAt: null })])?.id,
		).toBe("set");
	});

	it("passes over hidden books and series", () => {
		expect(
			pickNowReading([book("h", { hideFromProfile: true }), book("s", { seriesId: "x" })]),
		).toBeNull();
	});
});
