import type { OpenLibraryMatch } from "@/services/open-library/client";
import { FIELD_LIMITS } from "./book-fields";

/** Open Library refuses a shorter one. */
const MIN_QUERY_CHARS = 3;
const MAX_QUERY_CHARS = 200;

const FILE_ENDING = /\.(epub|pdf|txt|html?|mobi|azw3?|fb2|cbz|cbr|zip)$/i;
/** What file names add to a title: "(retail)", "[v5.0]", "(epub)". */
const FILE_NOTE =
	/[([{](?:retail|epub|pdf|mobi|azw3?|v?\d+(?:\.\d+)+|www\.[^)\]}]*|z-?lib[^)\]}]*)[)\]}]/gi;

/** A title as a person would write it, from one a file name left behind. */
export function cleanTitle(title: string): string {
	return title
		.trim()
		.replace(FILE_ENDING, "")
		.replace(FILE_NOTE, " ")
		.replace(/_+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** Plain words for the search: its query language gives "-", "/", "~", "*", AND, OR and NOT a meaning. */
export function searchWords(text: string): string {
	return text
		.replace(/[^\p{L}\p{M}\p{N}'’.-]+/gu, " ")
		.replace(/(^|\s)[-.'’]+|[-.'’]+(?=\s|$)/gu, " ")
		.replace(/\b(AND|OR|NOT|TO)\b/g, (word) => word.toLowerCase())
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, MAX_QUERY_CHARS)
		.trim();
}

/** What to search for, and what to try when that finds nothing; null while there is too little to go by. */
export function searchQueryOf(title: string, author: string) {
	const titleWords = searchWords(cleanTitle(title));
	const query = searchWords(`${titleWords} ${author}`);
	if (query.length < MIN_QUERY_CHARS) return null;
	const hasFallback = titleWords.length >= MIN_QUERY_CHARS && titleWords !== query;
	return { query, fallback: hasFallback ? titleWords : null };
}

const wordsOf = (text: string) =>
	text
		.toLowerCase()
		.split(/[^\p{L}\p{M}\p{N}]+/u)
		.filter(Boolean);

/** The share of a title's words the reader's own title has. */
function closeness(title: string, own: string): number {
	const words = wordsOf(title);
	const known = new Set(wordsOf(own));
	return words.length > 0 ? words.filter((word) => known.has(word)).length / words.length : 0;
}

const EDITION_IS_CLOSE = 0.5;

export type FoundDetails = { title: string; author: string | null; coverId: number | null };

/**
 * A match as it would go into the book. The best edition names the book in its own
 * language, but only when it is near the title the book has: the search also returns
 * study guides and collections as editions.
 */
export function foundDetails(
	match: OpenLibraryMatch,
	own: { title: string; author: string },
): FoundDetails {
	const { edition } = match;
	const near = edition ? closeness(edition.title, own.title) : 0;
	const isEdition =
		edition !== null && near >= EDITION_IS_CLOSE && near >= closeness(match.title, own.title);
	const author =
		match.authors.find((name) => closeness(name, own.author) >= EDITION_IS_CLOSE) ??
		match.authors[0] ??
		null;
	return {
		title: isEdition ? edition.title : match.title,
		author,
		coverId: (isEdition ? edition.coverId : null) ?? match.coverId,
	};
}

/** Open Library's descriptions are Markdown with its own notes under a rule; a book keeps plain text. */
export function cleanDescription(description: string | null): string | null {
	const text = (description ?? "")
		.replace(/\r\n?/g, "\n")
		.split(
			/\n\s*(?:-{3,}|\*{3,}|_{3,})\s*(?:\n|$)|\n\s*\**(?:Also contained in\b|Contains:?\**[ \t]*(?:\n|$))/i,
		)[0]
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\[\d*\]/g, "$1")
		.replace(/^\s*\[\d+\]:.*$/gm, "")
		.replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
		.replace(/(?<![\p{L}\p{N}*_])([*_])(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}*_])/gu, "$2")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
		.slice(0, FIELD_LIMITS.description);
	return text || null;
}

export type DetailField = "title" | "author" | "description" | "cover";

export type OwnDetails = {
	title: string;
	author: string | null;
	/** The book's own, or the catalog's it shows instead. */
	description: string | null;
	hasCover: boolean;
};

/** Ticked from the start where the book has nothing, or a title that is a file name. */
export function isTickedByDefault(field: DetailField, own: OwnDetails): boolean {
	if (field === "title")
		return own.title.trim() === "" || cleanTitle(own.title) !== own.title.trim();
	if (field === "cover") return !own.hasCover;
	return !own[field]?.trim();
}

const isSame = (a: string | null, b: string | null) => (a ?? "").trim() === (b ?? "").trim();

/** The fields a match can change. A cover always can: two pictures are not compared. */
export function changedFields(
	found: FoundDetails & { description: string | null },
	own: OwnDetails,
): DetailField[] {
	const fields: DetailField[] = [];
	if (!isSame(found.title, own.title)) fields.push("title");
	if (found.author && !isSame(found.author, own.author)) fields.push("author");
	if (found.coverId !== null) fields.push("cover");
	if (found.description && !isSame(found.description, own.description)) fields.push("description");
	return fields;
}
