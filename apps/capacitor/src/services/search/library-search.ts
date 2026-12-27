import { and, desc, eq, isNull, or, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { db } from "../db/index";
import { bookmarks, books, type GlossaryEntry, glossaryEntries, highlights } from "../db/schema";
import {
	excerpt,
	likePattern,
	type Marked,
	markAny,
	markMatches,
	normalizeQuery,
	queryWords,
} from "./marked";

export type SearchKind = "book" | "text" | "highlight" | "bookmark" | "glossary";

export const SEARCH_KINDS: readonly SearchKind[] = [
	"book",
	"text",
	"highlight",
	"bookmark",
	"glossary",
];

/** The kinds `searchLibrary` finds with LIKE; text comes from the book text index. */
type LikeKind = Exclude<SearchKind, "text">;
const LIKE_KINDS: readonly LikeKind[] = ["book", "highlight", "bookmark", "glossary"];

export type SearchResult = {
	kind: SearchKind;
	id: string;
	/** Null for a glossary entry of every book. */
	bookId: string | null;
	bookTitle: string | null;
	title: Marked;
	sub: Marked | null;
	/** The whole highlight, note or entry text, for the preview. */
	detail: string | null;
	/** Where the result opens in its book; null opens it at its saved place. */
	word: number | null;
	/** A text hit's place: the UTF-16 offset of its match in the book's text, turned into a word on open. */
	char?: number;
	/** A text hit's whole passage with its matches, for the preview. */
	passage?: Marked;
	/** Where in its book the hit is, when the scope already knows; shown in place of the book. */
	place?: string;
	/** In the All view, the book's further text hits not shown there. */
	more?: number;
	date: number | null;
	/** A glossary hit's entry, for its sheet. */
	glossaryEntry?: GlossaryEntry;
};

export type SearchGroup = {
	kind: SearchKind;
	count: number;
	/** The count hit the cap: there are at least that many. */
	isCapped?: boolean;
	items: SearchResult[];
	/** The rows the All view takes from, when not the first `items`. */
	overview?: SearchResult[];
};

/** Rows read per kind; a count at the cap means at least that many. */
export const KIND_LIMIT = 500;

const contains = (column: SQLWrapper, pattern: string): SQL =>
	sql`${column} LIKE ${pattern} ESCAPE '\\'`;

/** A book matches when every word is in its title or its author, so the two can be typed together.
 *  The query as typed, in one of the two, comes first. */
async function searchBooks(query: string, pattern: string): Promise<SearchResult[]> {
	const words = queryWords(query);
	const asTyped = sql`(${contains(books.title, pattern)} OR ${contains(books.author, pattern)})`;
	const rows = await db
		.select({
			id: books.id,
			title: books.title,
			author: books.author,
			lastRead: books.lastRead,
		})
		.from(books)
		.where(
			and(
				eq(books.deleted, false),
				isNull(books.seriesId),
				...words.map((word) => {
					const wordPattern = likePattern(word);
					return or(contains(books.title, wordPattern), contains(books.author, wordPattern));
				}),
			),
		)
		.orderBy(sql`coalesce(${asTyped}, 0) DESC`, desc(books.lastRead), desc(books.addedAt))
		.limit(KIND_LIMIT);
	return rows.map((r) => {
		const isAsTyped = [r.title, r.author ?? ""].some(
			(text) => markMatches(text, query).matches.length > 0,
		);
		const terms = isAsTyped ? [query] : words;
		return {
			kind: "book",
			id: r.id,
			bookId: r.id,
			bookTitle: r.title,
			title: markAny(r.title, terms),
			sub: r.author ? markAny(r.author, terms) : null,
			detail: null,
			word: null,
			date: r.lastRead,
		};
	});
}

async function searchHighlights(query: string, pattern: string): Promise<SearchResult[]> {
	const rows = await db
		.select({
			id: highlights.id,
			bookId: highlights.bookId,
			bookTitle: books.title,
			text: highlights.text,
			note: highlights.note,
			startWord: highlights.startWord,
			updatedAt: highlights.updatedAt,
		})
		.from(highlights)
		.innerJoin(books, eq(books.id, highlights.bookId))
		.where(
			and(
				eq(books.deleted, false),
				or(contains(highlights.text, pattern), contains(highlights.note, pattern)),
			),
		)
		.orderBy(desc(highlights.updatedAt))
		.limit(KIND_LIMIT);
	return rows.map((r) => {
		const text = r.text ?? "";
		const note = r.note ?? "";
		return {
			kind: "highlight",
			id: r.id,
			bookId: r.bookId,
			bookTitle: r.bookTitle,
			title: excerpt(text || note, query),
			sub: text && note ? excerpt(note, query) : null,
			detail: [text, note].filter(Boolean).join("\n\n"),
			word: r.startWord,
			date: r.updatedAt,
		};
	});
}

async function searchBookmarks(query: string, pattern: string): Promise<SearchResult[]> {
	const rows = await db
		.select({
			id: bookmarks.id,
			bookId: bookmarks.bookId,
			bookTitle: books.title,
			label: bookmarks.label,
			word: bookmarks.word,
			createdAt: bookmarks.createdAt,
		})
		.from(bookmarks)
		.innerJoin(books, eq(books.id, bookmarks.bookId))
		.where(
			and(
				eq(bookmarks.deleted, false),
				eq(books.deleted, false),
				contains(bookmarks.label, pattern),
			),
		)
		.orderBy(desc(bookmarks.createdAt))
		.limit(KIND_LIMIT);
	return rows.map((r) => ({
		kind: "bookmark",
		id: r.id,
		bookId: r.bookId,
		bookTitle: r.bookTitle,
		title: excerpt(r.label ?? "", query),
		sub: null,
		detail: r.label,
		word: r.word,
		date: r.createdAt,
	}));
}

async function searchGlossary(query: string, pattern: string): Promise<SearchResult[]> {
	const rows = await db
		.select({ entry: glossaryEntries, bookTitle: books.title })
		.from(glossaryEntries)
		.leftJoin(books, eq(books.id, glossaryEntries.bookId))
		.where(
			and(
				or(isNull(glossaryEntries.bookId), eq(books.deleted, false)),
				or(contains(glossaryEntries.label, pattern), contains(glossaryEntries.notes, pattern)),
			),
		)
		.orderBy(desc(glossaryEntries.updatedAt))
		.limit(KIND_LIMIT);
	return rows.map(({ entry, bookTitle }) => ({
		kind: "glossary",
		id: entry.id,
		bookId: entry.bookId,
		bookTitle: entry.bookId ? bookTitle : null,
		title: markMatches(entry.label, query),
		sub: entry.notes ? excerpt(entry.notes, query) : null,
		detail: entry.notes,
		word: null,
		date: entry.updatedAt,
		glossaryEntry: entry,
	}));
}

const SOURCES: Record<LikeKind, (query: string, pattern: string) => Promise<SearchResult[]>> = {
	book: searchBooks,
	highlight: searchHighlights,
	bookmark: searchBookmarks,
	glossary: searchGlossary,
};

/** Every LIKE kind's hits for `raw`, in kind order; a kind without hits has no group. */
export async function searchLibrary(raw: string, signal?: AbortSignal): Promise<SearchGroup[]> {
	const query = normalizeQuery(raw);
	if (!query) return [];
	const pattern = likePattern(query);
	const found = await Promise.all(LIKE_KINDS.map((kind) => SOURCES[kind](query, pattern)));
	signal?.throwIfAborted();
	return LIKE_KINDS.flatMap((kind, i) => {
		const items = found[i] ?? [];
		return items.length > 0
			? [{ kind, count: items.length, isCapped: items.length === KIND_LIMIT, items }]
			: [];
	});
}
