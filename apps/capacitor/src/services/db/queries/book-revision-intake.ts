import {
	type EqualRun,
	MAX_SYNCED_CONTENT_BYTES,
	type RevisionTranslator,
	revisionContentHash,
	shiftedRange,
	shiftedSession,
	tokenizerVersionOf,
	translateThroughRevisions,
	WordIndex,
	wordPos,
} from "@lesefluss/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { AppDatabase } from "../adapter";
import { writeTransaction } from "../index";
import { appendLongText, LONG_TEXT_CHUNK, type LongTextExecutor } from "../long-text";
import {
	bookContent,
	bookmarks,
	books,
	highlights,
	type ImageAnchor,
	readingGoals,
	readingSessions,
} from "../schema";
import { loadBookWordIndex } from "./books";
import { carryDeviceBookRevisions, isBookOnDeviceAtRev } from "./device-book-revisions";

/** A later revision of a book's text, as a pull delivers it. */
export type BookRevisionIntake = {
	bookId: string;
	/** The revision the device holds; the intake is refused once the row moved on from it. */
	fromRev: number;
	toRev: number;
	content: string;
	chapters: string | null;
	linkRanges: string | null;
	tokenizerVersion: number;
	/** One map per step, `fromRev + 1` to `toRev`, in order. */
	maps: readonly (readonly EqualRun[])[];
	/**
	 * Runs last inside the transaction, synchronously before the commit; false
	 * rolls the intake back. Lets the caller re-check, at the one moment nothing
	 * else can read the book, that no reader opened the old text meanwhile.
	 */
	claim?: () => boolean;
};

class Unclaimed extends Error {}

/**
 * Replaces a book's text with a later revision and carries every anchor of the
 * book onto it: the position, highlights, bookmarks, sittings, goals and image
 * anchors; a device revision row keeps what the device's offsets in the old text
 * need. A word that is gone moves to the nearest one left; a highlight's ends
 * move inward so it never grows. One transaction, so a crash leaves the
 * old text with the old anchors. No `updated_at` moves: the words are the same
 * ones, and a stamp would pass the carried position off as a newer read.
 * False, and nothing written, when the book is gone or holds another revision.
 */
export async function takeInBookRevision(intake: BookRevisionIntake): Promise<boolean> {
	if (intake.maps.length !== intake.toRev - intake.fromRev) return false;
	const steps = intake.maps.map((runs) => ({ runs: [...runs] }));
	const shift: RevisionTranslator = (position, snap) =>
		translateThroughRevisions(steps, position, snap);
	const tokenizerVersion = tokenizerVersionOf(intake.tokenizerVersion);
	const wi = WordIndex.build(intake.content, tokenizerVersion);
	const size = new TextEncoder().encode(intake.content).length;
	const wordIndexJson = size > MAX_SYNCED_CONTENT_BYTES ? null : JSON.stringify(wi.serialize());
	const contentHash = revisionContentHash(intake.content, tokenizerVersion);
	const heldIndexJson = await heldRevisionIndexJson(intake.bookId, intake.fromRev);

	const written = writeTransaction(async (tx) => {
		const [book] = await tx
			.select({
				wordPosition: books.wordPosition,
				contentRev: books.contentRev,
				deleted: books.deleted,
			})
			.from(books)
			.where(eq(books.id, intake.bookId));
		if (!book || book.deleted || book.contentRev !== intake.fromRev) return false;
		const [content] = await tx
			.select({ imageAnchors: bookContent.imageAnchors })
			.from(bookContent)
			.where(eq(bookContent.bookId, intake.bookId));
		if (!content) return false;

		await tx
			.update(books)
			.set({
				wordPosition: wordPos(shift(book.wordPosition).position),
				wordCount: wi.wordCount,
				size,
				tokenizerVersion,
				contentRev: intake.toRev,
				contentHash,
			})
			.where(eq(books.id, intake.bookId));
		await writeContent(tx, intake, shiftedImageAnchors(shift, content.imageAnchors), wordIndexJson);
		await shiftAnchors(tx, intake.bookId, shift);
		await carryDeviceBookRevisions(tx, intake.bookId, intake.fromRev, heldIndexJson, intake.maps);
		if (intake.claim && !intake.claim()) throw new Unclaimed();
		return true;
	});
	return written.catch((err) => {
		if (err instanceof Unclaimed) return false;
		throw err;
	});
}

/** The index of the text being replaced, when the device holds exactly that text. */
async function heldRevisionIndexJson(bookId: string, fromRev: number): Promise<string | null> {
	if (!(await isBookOnDeviceAtRev(bookId, fromRev))) return null;
	const index = await loadBookWordIndex(bookId);
	return index ? JSON.stringify(index.serialize()) : null;
}

async function writeContent(
	tx: AppDatabase,
	intake: BookRevisionIntake,
	imageAnchors: string | null,
	wordIndexJson: string | null,
): Promise<void> {
	const fitsOneChunk =
		intake.content.length <= LONG_TEXT_CHUNK && (wordIndexJson?.length ?? 0) <= LONG_TEXT_CHUNK;
	await tx
		.update(bookContent)
		.set({
			content: fitsOneChunk ? intake.content : "",
			wordIndex: fitsOneChunk || wordIndexJson === null ? wordIndexJson : "",
			chapters: intake.chapters,
			linkRanges: intake.linkRanges,
			imageAnchors,
		})
		.where(eq(bookContent.bookId, intake.bookId));
	if (fitsOneChunk) return;
	const exec: LongTextExecutor = {
		run: (q) => tx.run(q),
		get: (q) => tx.get(q) as Promise<unknown[] | undefined>,
	};
	await appendLongText(
		exec,
		bookContent,
		bookContent.content,
		bookContent.bookId,
		intake.bookId,
		intake.content,
	);
	if (wordIndexJson !== null) {
		await appendLongText(
			exec,
			bookContent,
			bookContent.wordIndex,
			bookContent.bookId,
			intake.bookId,
			wordIndexJson,
		);
	}
}

function shiftedImageAnchors(shift: RevisionTranslator, raw: string | null): string | null {
	if (raw === null) return null;
	let anchors: ImageAnchor[];
	try {
		anchors = JSON.parse(raw) as ImageAnchor[];
	} catch {
		return null;
	}
	// An image precedes its word, so one whose word is gone stays before what follows.
	return JSON.stringify(anchors.map((a) => ({ ...a, word: shift(a.word, "forward").position })));
}

async function shiftAnchors(
	tx: AppDatabase,
	bookId: string,
	shift: RevisionTranslator,
): Promise<void> {
	const at = (p: number) => wordPos(shift(p).position);

	const marks = await tx
		.select({ id: highlights.id, ...rangeColumns })
		.from(highlights)
		.where(eq(highlights.bookId, bookId));
	await updateEach(
		tx,
		highlights,
		highlights.id,
		rangeColumns,
		marks.map((h) => {
			const moved = shiftedRange(shift, h);
			return {
				id: h.id,
				from: h,
				to: {
					startWord: moved.startWord,
					startCharInWord: moved.startCharInWord,
					endWord: moved.endWord,
					endCharInWord: moved.endCharInWord,
				},
			};
		}),
	);

	const markedColumns = { word: bookmarks.word };
	const marked = await tx
		.select({ id: bookmarks.id, ...markedColumns })
		.from(bookmarks)
		.where(and(eq(bookmarks.bookId, bookId), eq(bookmarks.deleted, false)));
	await updateEach(
		tx,
		bookmarks,
		bookmarks.id,
		markedColumns,
		marked.map((b) => ({ id: b.id, from: b, to: { word: at(b.word) } })),
	);

	const sittingColumns = {
		startWord: readingSessions.startWord,
		endWord: readingSessions.endWord,
		furthestWord: readingSessions.furthestWord,
	};
	const sittings = await tx
		.select({ id: readingSessions.id, ...sittingColumns })
		.from(readingSessions)
		.where(eq(readingSessions.bookId, bookId));
	await updateEach(
		tx,
		readingSessions,
		readingSessions.id,
		sittingColumns,
		sittings.map((s) => {
			const moved = shiftedSession(shift, s);
			return {
				id: s.id,
				from: s,
				to: {
					startWord: moved.startWord,
					endWord: moved.endWord,
					furthestWord: moved.furthestWord ?? null,
				},
			};
		}),
	);

	const goalColumns = {
		startWord: readingGoals.startWord,
		planStartWord: readingGoals.planStartWord,
	};
	const goals = await tx
		.select({ id: readingGoals.id, ...goalColumns })
		.from(readingGoals)
		.where(and(eq(readingGoals.bookId, bookId), eq(readingGoals.deleted, false)));
	await updateEach(
		tx,
		readingGoals,
		readingGoals.id,
		goalColumns,
		goals.map((g) => ({
			id: g.id,
			from: g,
			to: { startWord: at(g.startWord), planStartWord: at(g.planStartWord) },
		})),
	);
}

type AnchorValues<K extends string> = Record<K, number | null>;

// Below the 999 bound parameters of the SQLite builds older Android ships.
const MAX_BOUND_PARAMS = 900;

/**
 * Writes the moved rows of one table, a chunk of rows per statement: an intake
 * holds the one write queue, and a statement per anchor of a long-read book
 * kept the reader's position save waiting past its watchdog.
 */
async function updateEach<K extends string>(
	tx: AppDatabase,
	table: SQLiteTable,
	idColumn: SQLiteColumn,
	columns: Record<K, SQLiteColumn>,
	rows: { id: string; from: AnchorValues<NoInfer<K>>; to: AnchorValues<NoInfer<K>> }[],
): Promise<void> {
	const keys = Object.keys(columns) as K[];
	const moved = rows.filter((r) => keys.some((k) => r.from[k] !== r.to[k]));
	const perStatement = Math.floor(MAX_BOUND_PARAMS / (2 * keys.length + 1));
	for (let i = 0; i < moved.length; i += perStatement) {
		const chunk = moved.slice(i, i + perStatement);
		const set = Object.fromEntries(
			keys.map((k) => [
				k,
				sql`CASE ${idColumn} ${sql.join(
					chunk.map((r) => sql`WHEN ${r.id} THEN ${r.to[k]}`),
					sql` `,
				)} END`,
			]),
		);
		await tx
			.update(table)
			.set(set)
			.where(
				inArray(
					idColumn,
					chunk.map((r) => r.id),
				),
			);
	}
}

const rangeColumns = {
	startWord: highlights.startWord,
	startCharInWord: highlights.startCharInWord,
	endWord: highlights.endWord,
	endCharInWord: highlights.endCharInWord,
};
