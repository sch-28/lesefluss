import { highlightSnippet, PROFILE_HIGHLIGHT_MAX_CHARS } from "@lesefluss/core";
import type { Book, Series } from "../db/schema";
import { exportBookAuthor, exportBookTitle } from "../export/markdown";
import type { ShareCardData } from "./render";

export type QuoteAttribution = { title: string; author: string | null };

/** Title and author as every export names them; a serial chapter shows its series and chapter number. */
export function quoteAttribution(
	book: Pick<Book, "title" | "author" | "seriesId" | "chapterIndex">,
	series: Pick<Series, "id" | "title" | "author"> | null | undefined,
): QuoteAttribution {
	const map = new Map(series ? [[series.id, series as Series]] : []);
	return {
		title: exportBookTitle(book as Book, map),
		author: exportBookAuthor(book as Book, map) || null,
	};
}

/** Too long for the image card and for friends: such a highlight is shared as text only. */
export function isOverSnippetCap(text: string): boolean {
	return highlightSnippet(text).length > PROFILE_HIGHLIGHT_MAX_CHARS;
}

/** The quote card. It never carries a name or handle, and the note only when the user chose it. */
export function quoteCardData(input: {
	text: string;
	note: string | null;
	includeNote: boolean;
	attribution: QuoteAttribution;
	cover: string | null;
}): Extract<ShareCardData, { kind: "quote" }> {
	const note = input.includeNote ? input.note?.trim() || null : null;
	return {
		kind: "quote",
		kicker: "Highlight",
		quote: highlightSnippet(input.text),
		note,
		title: input.attribution.title,
		author: input.attribution.author,
		cover: input.cover,
	};
}

/** The plain-text export: the full highlight, uncapped like the Markdown export, always attributed. */
export function quoteText(input: {
	text: string;
	note: string | null;
	includeNote: boolean;
	attribution: QuoteAttribution;
}): string {
	const { title, author } = input.attribution;
	const lines = [
		`“${highlightSnippet(input.text)}”`,
		"",
		`— ${title}${author ? `, ${author}` : ""}`,
	];
	const note = input.includeNote ? input.note?.trim() : null;
	if (note) lines.push("", `My note: ${note}`);
	return lines.join("\n");
}
