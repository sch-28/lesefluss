/**
 * Percent of a book read that counted as finished before the finish was stored
 * (see `isLegacyFinishedPosition`), and the share that is on pace once a goal's
 * date has come.
 */
export const FINISHED_PERCENT_THRESHOLD = 95;

/** Structural rather than `Book`, so aggregated works (a rolled-up serial) share
 *  the one clamped formula instead of re-deriving it. */
export function readingProgress(work: { wordCount: number; wordPosition: number }): number {
	if (work.wordCount <= 0) return 0;
	return Math.min(100, Math.round((work.wordPosition / work.wordCount) * 100));
}

/**
 * What a book's position counts. A page book has only pages: its position is
 * `page * POSITIONS_PER_PAGE + permille` and its count `pageCount * POSITIONS_PER_PAGE`.
 */
export type PositionUnit = "word" | "page";

export const POSITIONS_PER_PAGE = 1000;

export function isPositionUnit(value: unknown): value is PositionUnit {
	return value === "word" || value === "page";
}

/**
 * The one finished rule, for app and server: a book is finished when it holds a
 * finish time. That time is set once, by reaching the real end while reading or
 * by Mark as finished, and only Mark as not finished clears it; a position never
 * decides it, so a book at 96 % is not finished and a reread does not un-finish one.
 */
export function isFinished(book: { finishedAt?: number | Date | null }): boolean {
	return book.finishedAt != null;
}

/**
 * The finished rule before LESE-327, by position alone: 95 % of the words, or a
 * page book's last page. For books whose finish was never stored (the one-time
 * backfill, a client too old to send a finish of its own), and as the end of a
 * buddy-read re-read, whose stored finish predates joining.
 */
export function isLegacyFinishedPosition(
	wordPosition: number,
	wordCount: number,
	unit: PositionUnit = "word",
): boolean {
	if (wordCount <= 0) return false;
	if (unit === "page") return isOnLastPage(wordPosition, wordCount);
	return wordPosition * 100 >= wordCount * FINISHED_PERCENT_THRESHOLD;
}

/** A page book's position on its last page (a one-page book's only page included). */
export function isOnLastPage(position: number, count: number): boolean {
	return count > 0 && position >= count - POSITIONS_PER_PAGE;
}

export function unitOf(book: { positionUnit?: string | null }): PositionUnit {
	return book.positionUnit === "page" ? "page" : "word";
}

/** Only a book with words has the word features: listening, RSVP, search, highlights, word stats. */
export function hasWords(book: { positionUnit?: string | null }): boolean {
	return unitOf(book) === "word";
}

/**
 * Percent read in the book's own unit. A page book's position is the page and
 * the spot on it; on its last page it reads 100, where plain division would
 * leave a 10-page comic at 90.
 */
export function progressPercent(book: {
	wordPosition: number;
	wordCount: number;
	positionUnit?: string | null;
}): number {
	if (unitOf(book) === "page" && isOnLastPage(book.wordPosition, book.wordCount)) return 100;
	return readingProgress(book);
}

/**
 * Ratings count half-stars, so the column runs 1..10 and 7 means three and a
 * half. An integer rather than a real: SQLite cannot change a column's declared
 * type without rebuilding the table, and halves stored as 0.5 steps would drift
 * through the JSON and Postgres round trip.
 */
export const RATING_STARS = 5;
/** Half-stars per whole star. The rating column counts these. */
export const HALF_STARS_PER_STAR = 2;
export const RATING_MAX = RATING_STARS * HALF_STARS_PER_STAR;

/** Whole and half stars a rating fills, for rendering. */
export function ratingStars(rating: number): number {
	return rating / HALF_STARS_PER_STAR;
}

/** How much of star `star` (1-based) a rating fills: 0 empty, 1 half, 2 full. */
export function starFill(rating: number | null, star: number): 0 | 1 | 2 {
	const filled = (rating ?? 0) - (star - 1) * HALF_STARS_PER_STAR;
	return Math.min(HALF_STARS_PER_STAR, Math.max(0, filled)) as 0 | 1 | 2;
}

/**
 * Rating after tapping star `star` (1-based) when `current` is set.
 *
 * A tap sets that star full; tapping the star that is already full drops it to
 * half; tapping again returns it to full. Clearing is a separate control, so no
 * tap sequence can leave the reader unable to express "one half star".
 */
export function nextRating(current: number | null, star: number): number {
	const full = star * HALF_STARS_PER_STAR;
	return current === full ? full - 1 : full;
}

/**
 * Shelf a book sits on. `dropped` has no derivation: abandoning a book is a
 * decision, not something a reading position can imply.
 */
export const BOOK_STATUSES = ["want", "reading", "finished", "dropped"] as const;

export type BookStatus = (typeof BOOK_STATUSES)[number];

/** One vocabulary for the shelves, so the app and the website cannot drift. */
export const BOOK_STATUS_LABELS: Record<BookStatus, string> = {
	want: "Want to read",
	reading: "Reading",
	finished: "Finished",
	dropped: "Dropped",
};

/** Tags as stored in the `tags` column: a JSON array, tolerant of a malformed
 *  value so one bad row cannot break a library screen. */
export function parseBookTags(raw: string | null): string[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
	} catch {
		return [];
	}
}

export function serializeBookTags(tags: string[]): string | null {
	return tags.length > 0 ? JSON.stringify(tags) : null;
}

export function isBookStatus(value: unknown): value is BookStatus {
	return typeof value === "string" && (BOOK_STATUSES as readonly string[]).includes(value);
}

/**
 * Active reading time that makes a sitting real: it is written as a session and
 * records the book's first sitting. Opening a book and glancing at it stays below it.
 */
export const REAL_SITTING_MS = 60_000;

/**
 * A sitting's reading time in whole minutes, rounded to the nearest: the one
 * count every list, total and milestone adds up, so they agree to the minute
 * without losing half a minute per sitting.
 */
export const sittingMinutes = (durationMs: number): number =>
	Math.max(0, Math.round(durationMs / 60_000));

/**
 * Shelf a book belongs on, from its own `status` when the reader set one and
 * from reading progress otherwise.
 *
 * A stored status holds until the reader changes it or a real sitting moves it
 * on (see `statusAfterRealSitting`). Without one, a finished book (`isFinished`)
 * is Finished whatever its position, and a saved place past the start is Reading
 * with or without a real sitting; Reset progress takes a book off the shelf.
 */
export function bookStatus(book: {
	wordCount: number;
	wordPosition: number;
	positionUnit?: string | null;
	status?: string | null;
	finishedAt?: number | Date | null;
	firstSittingAt?: number | Date | null;
}): BookStatus {
	if (isBookStatus(book.status)) return book.status;
	if (isFinished(book)) return "finished";
	return book.wordPosition > 0 ? "reading" : "want";
}

/**
 * The shelf others see a book on (feed, profile, Now reading) and that seeds the
 * reader's picks: as `bookStatus`, but an automatic Reading needs a real sitting,
 * so a glance at a book is not news.
 */
export function sharedStatus(
	book: Parameters<typeof bookStatus>[0] & { firstSittingAt: number | Date | null | undefined },
): BookStatus {
	const status = bookStatus(book);
	if (status !== "reading" || isBookStatus(book.status)) return status;
	const { wordPosition, firstSittingAt } = book;
	return hasRealProgress({ wordPosition, firstSittingAt }) ? "reading" : "want";
}

/** Past the start with a real sitting behind it. Mirrors `hasRealProgressSql` in the app's queries. */
export function hasRealProgress(book: {
	wordPosition: number;
	firstSittingAt: number | Date | null | undefined;
}): boolean {
	return book.firstSittingAt != null && book.wordPosition > 0;
}

/**
 * The stored status after a real sitting on the book, or undefined to leave it.
 * Want to read and Dropped go back to automatic (which the sitting's marker
 * makes Reading), or to Reading itself on a book once finished, where automatic
 * would say Finished. Finished stays, so a reread does not un-finish a book.
 */
export function statusAfterRealSitting(book: {
	status?: string | null;
	finishedAt?: number | Date | null;
}): "reading" | null | undefined {
	if (book.status !== "want" && book.status !== "dropped") return undefined;
	return book.finishedAt != null ? "reading" : null;
}

const NAME_SUFFIX = /^(jr|sr|[ivx]+|ph\.?d|md)\.?$/i;
const SURNAME_PARTICLE = /^(van|von|de|da|di|du|del|der|le|la|st\.?)\s/i;

function firstLast(name: string): string {
	const pieces = name.split(",").map((p) => p.trim());
	if (pieces.length !== 2) return name;
	const [last, first] = pieces as [string, string];
	if (!last || !first || NAME_SUFFIX.test(first)) return name;
	// "Jay Kristoff, Amie Kaufman" is two authors, not one turned around.
	const isTwoNames = /\s/.test(last) && /\s/.test(first) && !SURNAME_PARTICLE.test(last);
	return isTwoNames ? name : `${first} ${last}`;
}

/**
 * An author as "First Last": a catalogue's "Last, First" is turned around, each
 * name of a "; " or " & " list on its own. A suffix after the comma
 * ("King, Jr.") or more than one comma leaves the name as written.
 */
export function displayAuthor(author: string): string {
	return author
		.split(/(\s*;\s*|\s+&\s+|\s+and\s+)/)
		.map((part, i) => (i % 2 === 1 ? part : firstLast(part.trim())))
		.join("")
		.trim();
}
