import { describe, expect, it } from "vitest";
import { landsOnParagraphTop } from "../jump-landing";

const start = {
	isParagraphStart: true,
	hasChapterHeading: false,
	opensChapter: false,
	hasLeadingFigures: false,
};

describe("where a classic jump lands", () => {
	it("a chapter start under a title image lands on the image, as under an injected title", () => {
		expect(landsOnParagraphTop({ ...start, opensChapter: true, hasLeadingFigures: true })).toBe(
			true,
		);
		expect(landsOnParagraphTop({ ...start, opensChapter: true, hasChapterHeading: true })).toBe(
			true,
		);
	});

	it("a paragraph after a mid-chapter illustration lands on its own line, so a search hit stays in view", () => {
		expect(landsOnParagraphTop({ ...start, hasLeadingFigures: true })).toBe(false);
	});

	it("a plain paragraph start, or a word inside the paragraph, lands on the word's line", () => {
		expect(landsOnParagraphTop({ ...start, opensChapter: true })).toBe(false);
		expect(
			landsOnParagraphTop({
				isParagraphStart: false,
				hasChapterHeading: true,
				opensChapter: true,
				hasLeadingFigures: true,
			}),
		).toBe(false);
	});
});
