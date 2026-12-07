import type { BookMarkup } from "@lesefluss/core";
import { ensureFullDocument } from "../parsers/html";
import { ImportDeadline } from "../utils/import-limits";
import { convertDocument } from "./document";

/** A web serial chapter is one page: a few seconds of converting it is already a broken page. */
const MAX_CHAPTER_CONVERT_MS = 5_000;

/**
 * A web serial chapter's HTML through the book-format converter, for its
 * markup only: the chapter's text stays its frozen extraction (ADR-0007), so
 * this text is what the markup is aligned from, never what is stored.
 */
export async function convertChapterHtml(
	html: string,
): Promise<{ text: string; markup: BookMarkup }> {
	const deadline = new ImportDeadline(Date.now, MAX_CHAPTER_CONVERT_MS);
	const doc = new DOMParser().parseFromString(ensureFullDocument(html), "text/html");
	// A page style sheet's selectors can match for seconds inside one call the deadline cannot cut.
	for (const style of Array.from(doc.querySelectorAll("style"))) style.remove();
	const converted = await convertDocument({ doc, mime: "text/html" }, { deadline });
	return { text: converted.text, markup: { ...converted.markup, chapters: [] } };
}
