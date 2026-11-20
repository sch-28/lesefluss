import { WordIndex } from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
	start: vi.fn(async (_options: unknown) => {}),
	addListener: vi.fn(async () => ({ remove: async () => {} })),
}));
vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => "android" },
	registerPlugin: () => native,
}));

const { ReadAloud } = await import("../index");

describe("a read-aloud session on Android", () => {
	it("gives the native player the book, its text revision and each segment's words", async () => {
		const content = "One two three. Four five six.";
		const session = new ReadAloud({
			bookId: "b1",
			contentRev: 3,
			content,
			wordIndex: WordIndex.build(content),
			chapters: [],
			startWord: 0,
			title: "Book",
			author: null,
			cover: null,
			language: "en",
			speech: { rate: 1, pitch: 1, voice: null, rewindWords: 8 },
			onWord: () => {},
			onPlayingChange: () => {},
			onFinished: () => {},
			onSleepTimerChange: () => {},
		});
		await session.start();

		const sent = native.start.mock.calls[0]?.[0] as {
			bookId: string;
			contentRev: number;
			segments: { text: string; words: number[]; charStarts: number[] }[];
		};
		expect(sent).toMatchObject({ bookId: "b1", contentRev: 3 });
		expect(sent.segments.map(({ words, charStarts }) => ({ words, charStarts }))).toEqual([
			{ words: [0, 1, 2], charStarts: [0, 4, 8] },
			{ words: [3, 4, 5], charStarts: [0, 5, 10] },
		]);
	});
});
