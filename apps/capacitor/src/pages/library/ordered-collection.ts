import { bookStatus, displayAuthor } from "@lesefluss/core";
import { formatSeriesNumber } from "../../components/collections/series-numbering";
import type { EntryOrder } from "../../services/db/queries/collection-entries";
import type { MembershipOrder } from "../../services/db/queries/collections";
import type { Book, CollectionBook, CollectionEntry } from "../../services/db/schema";
import { memberNumber } from "../../services/member-number";

export type OrderedRow = {
	book: Book;
	/** The membership's own #N; a reorder writes it. */
	seriesIndex: number | null;
	position: number | null;
	/** The #N the row shows: the membership's, else the book's own series number. */
	shownIndex: number | null;
};

/**
 * Members in the order the query gives them (#N, then position, then title),
 * without the ones whose book is not loaded. In a series, a member without its
 * own #N takes the book's series number, so a series reads in series order even
 * before anyone numbered it.
 */
export function orderedRows(
	members: readonly CollectionBook[],
	booksById: ReadonlyMap<string, Book>,
	isSeries = false,
): OrderedRow[] {
	const rows: OrderedRow[] = [];
	for (const m of members) {
		const book = booksById.get(m.bookId);
		if (!book) continue;
		const shownIndex = memberNumber(m.seriesIndex, isSeries, book.seriesIndex);
		rows.push({ book, seriesIndex: m.seriesIndex, position: m.position, shownIndex });
	}
	if (!isSeries) return rows;
	const rank = (r: OrderedRow) => r.shownIndex ?? Number.POSITIVE_INFINITY;
	return rows
		.map((r, i) => ({ r, i }))
		.sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
		.map(({ r }) => r);
}

/** `ids` with the one at `from` moved so it ends up at index `to`. */
export function moveItem<T>(ids: readonly T[], from: number, to: number): T[] {
	const next = [...ids];
	const [moved] = next.splice(from, 1);
	if (moved === undefined) return next;
	next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
	return next;
}

/**
 * Where a row dragged from `from` lands when dropped on row `over`, before or
 * after it. The result is the moved row's final index.
 */
export function dropIndex(from: number, over: number, after: boolean): number {
	const slot = after ? over + 1 : over;
	return slot > from ? slot - 1 : slot;
}

/** The writes that number `rows`, in this order, 1..N: only the rows whose #N changes. */
export function renumber(rows: readonly OrderedRow[]): MembershipOrder[] {
	const writes: MembershipOrder[] = [];
	rows.forEach((row, i) => {
		if (row.seriesIndex !== i + 1) {
			writes.push({ bookId: row.book.id, seriesIndex: i + 1, position: row.position });
		}
	});
	return writes;
}

export type OrderedSummary = { total: number; finished: number; reading: number };

export function orderedSummary(rows: readonly Pick<OrderedRow, "book">[]): OrderedSummary {
	let finished = 0;
	let reading = 0;
	for (const { book } of rows) {
		const status = bookStatus(book);
		if (status === "finished") finished++;
		else if (status === "reading") reading++;
	}
	return { total: rows.length, finished, reading };
}

export function summaryLabel({ total, finished, reading }: OrderedSummary): string {
	const parts = [`${total} ${total === 1 ? "book" : "books"}`];
	if (total > 1 && finished === total) parts.push("all finished");
	else if (finished > 0) parts.push(`${finished} finished`);
	if (reading > 0) parts.push(`${reading} reading`);
	return parts.join(" · ");
}

/** Runs of whole #N between 1 and the highest one that no book holds, as [first, last]. */
export function missingRuns(rows: readonly Pick<OrderedRow, "shownIndex">[]): [number, number][] {
	const held = [
		...new Set(
			rows.flatMap(({ shownIndex }) =>
				shownIndex !== null && Number.isInteger(shownIndex) && shownIndex > 0 ? [shownIndex] : [],
			),
		),
	].sort((a, b) => a - b);
	const runs: [number, number][] = [];
	let next = 1;
	for (const n of held) {
		if (n > next) runs.push([next, n - 1]);
		next = n + 1;
	}
	return runs;
}

/**
 * More gaps than books held means the numbers aren't one run (year-numbered anthologies,
 * a few picks from a long series), so naming them would mislead.
 */
export function missingLabel(runs: readonly [number, number][], heldCount: number): string | null {
	const count = runs.reduce((sum, [first, last]) => sum + last - first + 1, 0);
	if (count === 0 || count > heldCount) return null;
	if (runs.length > 3) return `missing ${count} books`;
	const parts = runs.map(([first, last]) =>
		first === last
			? formatSeriesNumber(first)
			: `${formatSeriesNumber(first)}${last === first + 1 ? ", " : "–"}${formatSeriesNumber(last)}`,
	);
	return `missing ${parts.join(", ")}`;
}

/**
 * A place no book in the library holds: an entry the user kept for a book, or
 * a whole #N in a series that nothing holds. Both render as one kind of row.
 */
export type MissingSlot =
	| { kind: "entry"; entry: CollectionEntry; index: number | null }
	| { kind: "gap"; index: number };

/**
 * The entries, and in a series each #N gap that no book or entry fills, in
 * #N order with unnumbered entries last. Gaps follow `missingLabel`'s rule:
 * more gaps than numbered places held means the numbers are not one run, so none show.
 */
export function missingSlots(
	rows: readonly Pick<OrderedRow, "shownIndex">[],
	entries: readonly CollectionEntry[],
	isSeries = false,
): MissingSlot[] {
	const slots: MissingSlot[] = entries.map((entry) => ({
		kind: "entry",
		entry,
		index: entry.seriesIndex,
	}));
	if (isSeries) {
		const held = [...rows, ...entries.map((e) => ({ shownIndex: e.seriesIndex }))];
		const runs = missingRuns(held);
		const count = runs.reduce((sum, [first, last]) => sum + last - first + 1, 0);
		const numbered = new Set(held.flatMap(({ shownIndex: n }) => (n !== null && n > 0 ? [n] : [])));
		if (count <= numbered.size) {
			for (const [first, last] of runs) {
				for (let index = first; index <= last; index++) slots.push({ kind: "gap", index });
			}
		}
	}
	const rank = (slot: MissingSlot) => slot.index ?? Number.POSITIVE_INFINITY;
	return slots
		.map((slot, i) => ({ slot, i }))
		.sort((a, b) => rank(a.slot) - rank(b.slot) || a.i - b.i)
		.map(({ slot }) => slot);
}

/** The series' author when every book that names one names the same. */
export function seriesAuthor(rows: readonly OrderedRow[]): string | null {
	const authors = new Set(
		rows.flatMap(({ book }) => (book.author ? [displayAuthor(book.author)] : [])),
	);
	return authors.size === 1 ? ([...authors][0] ?? null) : null;
}

/**
 * The series page's one action: go on with the book under way, else start the
 * first one not finished, else open the first again. A book without a #N gets
 * no number in the label: the caller names it by its title.
 */
export function nextInSeries(
	rows: readonly OrderedRow[],
): { row: OrderedRow; label: string } | null {
	const numbered = (verb: string, row: OrderedRow) => ({
		row,
		label: row.shownIndex === null ? verb : `${verb} ${formatSeriesNumber(row.shownIndex)}`,
	});
	const statuses = rows.map(({ book }) => bookStatus(book));
	const reading = statuses.indexOf("reading");
	if (reading >= 0) return numbered("Continue", rows[reading] as OrderedRow);
	const unread = statuses.findIndex((s) => s !== "finished" && s !== "dropped");
	if (unread >= 0) return numbered("Start", rows[unread] as OrderedRow);
	const first = rows[0];
	return first ? numbered("Open", first) : null;
}

export type CollectionSlot = { kind: "book"; row: OrderedRow; index: number | null } | MissingSlot;

/**
 * The collection page's one sequence: books, entries without a book and, in a
 * series, the numbers no one holds, in #N order. At an equal or no #N a manual
 * position decides (a shared copy's books and entries share one, the sender's
 * order); without one a book comes before an entry; unnumbered ones go last.
 */
export function collectionSlots(
	rows: readonly OrderedRow[],
	entries: readonly CollectionEntry[],
	isSeries = false,
): CollectionSlot[] {
	const books: CollectionSlot[] = rows.map((row) => ({
		kind: "book",
		row,
		index: row.shownIndex,
	}));
	const rank = (slot: CollectionSlot) => slot.index ?? Number.POSITIVE_INFINITY;
	const placed = (slot: CollectionSlot) =>
		(slot.kind === "book"
			? slot.row.position
			: slot.kind === "entry"
				? slot.entry.position
				: null) ?? Number.POSITIVE_INFINITY;
	return [...books, ...missingSlots(rows, entries, isSeries)]
		.map((slot, i) => ({ slot, i }))
		.sort((a, b) => rank(a.slot) - rank(b.slot) || placed(a.slot) - placed(b.slot) || a.i - b.i)
		.map(({ slot }) => slot);
}

export type MovableSlot = Exclude<CollectionSlot, { kind: "gap" }>;

export function movableSlots(slots: readonly CollectionSlot[]): MovableSlot[] {
	return slots.filter((slot): slot is MovableSlot => slot.kind !== "gap");
}

/**
 * The writes that number books and entries together, in this order, 1..N:
 * only those whose #N changes. A number no one held closes up.
 */
export function renumberSlots(slots: readonly MovableSlot[]): {
	books: MembershipOrder[];
	entries: EntryOrder[];
} {
	const books: MembershipOrder[] = [];
	const entries: EntryOrder[] = [];
	slots.forEach((slot, i) => {
		const n = i + 1;
		if (slot.kind === "book") {
			if (slot.row.seriesIndex !== n) {
				books.push({ bookId: slot.row.book.id, seriesIndex: n, position: slot.row.position });
			}
		} else if (slot.entry.seriesIndex !== n) {
			entries.push({ entryId: slot.entry.id, seriesIndex: n, position: slot.entry.position });
		}
	});
	return { books, entries };
}

/** The slots as they read after `renumberSlots`, for the optimistic view. */
export function numberedSlots(slots: readonly MovableSlot[]): MovableSlot[] {
	return slots.map((slot, i) =>
		slot.kind === "book"
			? { ...slot, index: i + 1, row: { ...slot.row, seriesIndex: i + 1, shownIndex: i + 1 } }
			: { ...slot, index: i + 1, entry: { ...slot.entry, seriesIndex: i + 1 } },
	);
}

/** An unordered collection in the order its books joined: a manual position first, then join time. */
export function joinedOrder(
	members: readonly CollectionBook[],
	booksById: ReadonlyMap<string, Book>,
): OrderedRow[] {
	return [...members]
		.sort(
			(a, b) =>
				(a.position ?? Number.POSITIVE_INFINITY) - (b.position ?? Number.POSITIVE_INFINITY) ||
				a.updatedAt - b.updatedAt,
		)
		.flatMap((m) => {
			const book = booksById.get(m.bookId);
			return book
				? [{ book, seriesIndex: m.seriesIndex, position: m.position, shownIndex: null }]
				: [];
		});
}

/** An unordered collection's Continue: the member read last. */
export function lastReadRow(rows: readonly OrderedRow[]): OrderedRow | null {
	let best: OrderedRow | null = null;
	for (const row of rows) {
		const at = row.book.lastRead;
		if (at !== null && (best === null || at > (best.book.lastRead ?? 0))) best = row;
	}
	return best;
}

/** "11 / 80 read", entries without a book counted in the total. */
export function readLabel(rows: readonly OrderedRow[], entryCount: number): string {
	const { finished, total } = orderedSummary(rows);
	return `${finished} / ${total + entryCount} read`;
}

export type NextInOrder =
	| { kind: "book"; slot: Extract<CollectionSlot, { kind: "book" }>; skipped: MissingSlot[] }
	| { kind: "end"; skipped: MissingSlot[] };

/**
 * What follows the book in an ordered collection's slots: the next book the
 * library holds, with the entries and #N gaps passed on the way, or the end of
 * the order. Null when the book is not one of the slots.
 */
export function nextInOrder(slots: readonly CollectionSlot[], bookId: string): NextInOrder | null {
	const at = slots.findIndex((slot) => slot.kind === "book" && slot.row.book.id === bookId);
	if (at < 0) return null;
	const skipped: MissingSlot[] = [];
	for (const slot of slots.slice(at + 1)) {
		if (slot.kind === "book") return { kind: "book", slot, skipped };
		skipped.push(slot);
	}
	return { kind: "end", skipped };
}

/** A missing place as the reader names it: "#3 Title", the title alone, or "#3". */
export function missingSlotName(slot: MissingSlot): string {
	const number = slot.index !== null ? formatSeriesNumber(slot.index) : null;
	if (slot.kind === "gap") return number ?? "";
	return number ? `${number} ${slot.entry.title}` : slot.entry.title;
}

const SHOWN_MISSING = 2;

/** The slots skipped to reach the next book, as one sentence naming the first few. */
export function missingSentence(skipped: readonly MissingSlot[]): string {
	const names = skipped.slice(0, SHOWN_MISSING).map(missingSlotName);
	const more = skipped.length - names.length;
	const list = more > 0 ? `${names.join(", ")} and ${more} more` : names.join(" and ");
	return `${list} ${skipped.length === 1 ? "is" : "are"} not in your library.`;
}
