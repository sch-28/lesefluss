import { extractParagraphs } from "@lesefluss/book-import";
import {
	type AlignResult,
	alignTexts,
	type BookMarkup,
	parseBookMarkup,
	WordIndex,
} from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const labs = vi.hoisted(() => ({ on: true }));
const { db, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
vi.mock("../../reader-labs", () => ({ isNewReaderOn: () => labs.on }));
vi.mock("../../sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../sync/server-clock", () => ({ serverNow: () => 1 }));
vi.mock("../../position-revisions", () => ({ recordOwnRevision: vi.fn(async () => {}) }));
vi.mock("../../sync/align-off-thread", () => ({
	alignOffThread: async (
		a: Parameters<typeof alignTexts>[0],
		b: Parameters<typeof alignTexts>[1],
	) => alignTexts(a, b),
}));
afterAll(close);

const { commitChapter, commitSeries } = await import("../commit");
const { deriveChapterMarkup } = await import("../chapter-markup");
const { queries } = await import("../../db/queries");

const FILLER = [
	"The road out of the valley climbed through the pines for most of the morning.",
	"Nobody spoke while the mules picked their way over the loose stones of the pass.",
	"At noon they stopped by the stream and ate the last of the bread from the town.",
	"The guide said the weather would hold until evening, and nobody believed him.",
];

/** A chapter as a provider hands it over: the text it extracts, and the HTML it extracted it from. */
function chapter(body: string) {
	const doc = new DOMParser().parseFromString(`<html><body>${body}</body></html>`, "text/html");
	return { content: extractParagraphs(doc.body), html: doc.body.innerHTML };
}

const CHAPTER = chapter(
	[
		...FILLER.map((p) => `<p>${p}</p>`),
		"<p>She ran <em>faster than ever</em> and <strong>shouted his name</strong> twice.</p>",
		'<p style="text-align:center">* * *</p>',
		...FILLER.map((p) => `<p>${p}</p>`),
	].join(""),
);

function styledText(markup: BookMarkup, text: string) {
	const slice = (r: { start: number; end: number }) => text.slice(r.start, r.end);
	return {
		marks: (type: string) => markup.marks.filter((m) => m.type === type).map(slice),
		sceneBreaks: () => markup.blocks.filter((b) => b.kind === "sceneBreak").map(slice),
	};
}

async function fetchedChapter(): Promise<string> {
	const series = await commitSeries(
		{
			title: "Serial",
			sourceUrl: "https://example.com/s",
			tocUrl: "https://example.com/s",
			provider: "royalroad",
		},
		[{ index: 0, title: "One", sourceUrl: "https://example.com/s/1" }],
	);
	const [row] = await queries.getSeriesChapters(series.id);
	await commitChapter(row.id, { status: "fetched", ...CHAPTER });
	return row.id;
}

beforeEach(() => {
	labs.on = true;
});

describe("a fetched web serial chapter", () => {
	it("keeps its extracted v1 text and word count and is styled from its HTML", async () => {
		const id = await fetchedChapter();
		const book = await queries.getBook(id);
		const stored = await queries.getBookContent(id);
		expect(stored?.content).toBe(CHAPTER.content);
		expect(book?.tokenizerVersion).toBe(1);
		expect(book?.wordCount).toBe(WordIndex.build(CHAPTER.content, 1).wordCount);

		const markup = parseBookMarkup(stored?.markup ?? "", CHAPTER.content);
		if (!markup) throw new Error("no markup stored");
		const s = styledText(markup, CHAPTER.content);
		expect(s.marks("em")).toEqual(["faster than ever"]);
		expect(s.marks("strong")).toEqual(["shouted his name"]);
		expect(s.sceneBreaks()).toEqual(["* * *"]);
	});

	it("stays plain with the labs reader off", async () => {
		labs.on = false;
		const id = await fetchedChapter();
		const stored = await queries.getBookContent(id);
		expect(stored?.content).toBe(CHAPTER.content);
		expect(stored?.markup).toBeNull();
	});

	it("drops the styling of a refetched text, and a late styling never lands on a new text", async () => {
		const id = await fetchedChapter();
		const refetched = `${CHAPTER.content}\n\nA new closing line.`;
		await queries.setChapterContent(id, refetched);
		expect((await queries.getBookContent(id))?.markup).toBeNull();
		expect(await queries.setChapterMarkup(id, "{}", CHAPTER.content)).toBe(false);
		expect((await queries.getBookContent(id))?.markup).toBeNull();
	});
});

describe("deriveChapterMarkup", () => {
	const stored = (content: string) => ({
		content,
		tokenizerVersion: 1 as const,
		wordIndex: WordIndex.build(content, 1),
	});

	it("leaves a stretch the stored text does not share unstyled", async () => {
		const content = CHAPTER.content.replace("faster than ever", "slowly along the wall");
		const json = await deriveChapterMarkup(CHAPTER.html, stored(content), async (a, b) =>
			alignTexts(a, b),
		);
		const markup = json && parseBookMarkup(json, content);
		if (!markup) throw new Error("no markup");
		const s = styledText(markup, content);
		expect(s.marks("em")).toEqual([]);
		expect(s.marks("strong")).toEqual(["shouted his name"]);
	});

	it("is null when the aligner refuses the pair", async () => {
		const refused = async (): Promise<AlignResult> =>
			({
				ok: false,
				reason: "too-different",
				message: "refused",
				stats: { sharedFraction: 0 },
			}) as unknown as AlignResult;
		expect(
			await deriveChapterMarkup(CHAPTER.html, stored("Entirely other words here."), refused),
		).toBeNull();
	});
});
