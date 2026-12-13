import {
	type EqualRun,
	identityMap,
	MAX_SYNCED_CONTENT_BYTES,
	type RevisionTranslator,
	refindHighlightRange,
	revisionContentHash,
	shiftedRange,
	shiftedSession,
	tokenizerVersionOf,
	translateThroughRevisions,
	WordIndex,
	type WordRange,
	wordPos,
} from "@lesefluss/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { recordRefind } from "../../moved-highlights";
import { touchBookText } from "../../search/text-index-signals";
import type { AppDatabase } from "../adapter";
import { db, writeTransaction } from "../index";
import { appendLongText, LONG_TEXT_CHUNK, type LongTextExecutor } from "../long-text";
import { forgetSameTextRevisions, recordSameTextRevision } from "../same-text-revisions";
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
import {
	advanceDeviceBookRevisionsIdentically,
	carryDeviceBookRevisions,
	isBookOnDeviceAtRev,
} from "./device-book-revisions";

/** A later revision of a book's text, or another text of its revision, as a pull delivers it. */
export type BookRevisionIntake = {
	bookId: string;
	/** The revision the device holds; the intake is refused once the row moved on from it. */
	fromRev: number;
	toRev: number;
	content: string;
	chapters: string | null;
	linkRanges: string | null;
	tokenizerVersion: number;
	/** Serialized book format markup over `content`; none clears the old text's. */
	markup?: string | null;
	/** The local importer made this text; left out, another device's did. */
	importerVersion?: number;
	/**
	 * One map per step, `fromRev + 1` to `toRev`, in order; when `aligned`, the
	 * one map from the device's own text, which may hold `toRev` already as
	 * another text of the same number.
	 */
	maps: readonly (readonly EqualRun[])[];
	aligned?: boolean;
	/**
	 * Runs last inside the transaction, synchronously before the commit; false
	 * rolls the intake back. Lets the caller re-check, at the one moment nothing
	 * else can read the book, that no reader opened the old text meanwhile.
	 */
	claim?: () => boolean;
};

class Unclaimed extends Error {}

/**
 * Replaces a book's text with a later revision (or, aligned, another text of
 * its revision) and carries every anchor of the book onto it: the position, highlights, bookmarks, sittings, goals and image
 * anchors; a device revision row keeps what the device's offsets in the old text
 * need. A word that is gone moves to the nearest one left; a highlight's ends
 * move inward so it never grows, and a highlight that lost a word is looked up
 * by its text nearby (found: put there; not found: marked moved). One
 * transaction, so a crash leaves the old text with the old anchors. No
 * `updated_at` moves but a re-found highlight's: the words are the same ones,
 * and a stamp would pass the carried position off as a newer read.
 * False, and nothing written, when the book is gone or holds another revision.
 */
export async function takeInBookRevision(intake: BookRevisionIntake): Promise<boolean> {
	if (!leadsToTarget(intake)) return false;
	const steps = intake.maps.map((runs) => ({ runs: [...runs] }));
	const shift: RevisionTranslator = (position, snap) =>
		translateThroughRevisions(steps, position, snap);
	const tokenizerVersion = tokenizerVersionOf(intake.tokenizerVersion);
	const wi = WordIndex.build(intake.content, tokenizerVersion);
	const size = new TextEncoder().encode(intake.content).length;
	const wordIndexJson = size > MAX_SYNCED_CONTENT_BYTES ? null : JSON.stringify(wi.serialize());
	const contentHash = revisionContentHash(intake.content, tokenizerVersion);
	const heldIndexJson = await heldRevisionIndexJson(intake.bookId, intake.fromRev);
	const refind = (text: string | null, near: WordRange) =>
		refindHighlightRange(wi, text, tokenizerVersion, near);
	let refinds: Refinds = { lost: [], foundIds: [], shifted: [] };

	const written = writeTransaction(async (tx) => {
		refinds = { lost: [], foundIds: [], shifted: [] };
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
				importerVersion: intake.importerVersion ?? null,
			})
			.where(eq(books.id, intake.bookId));
		await writeContent(tx, intake, shiftedImageAnchors(shift, content.imageAnchors), wordIndexJson);
		await shiftAnchors(tx, intake.bookId, shift, refind, refinds);
		await carryDeviceBookRevisions(
			tx,
			intake.bookId,
			intake.fromRev,
			intake.toRev,
			heldIndexJson,
			deviceMaps(intake, wi.wordCount),
		);
		if (intake.claim && !intake.claim()) throw new Unclaimed();
		// Only once claimed: a refused take-in leaves an open reader's same-text steps standing.
		forgetSameTextRevisions(intake.bookId);
		return true;
	});
	const taken = await written.catch((err) => {
		if (err instanceof Unclaimed) return false;
		throw err;
	});
	if (taken) {
		recordRefind(refinds.lost, refinds.foundIds, refinds.shifted);
		touchBookText(intake.bookId);
	}
	return taken;
}

function leadsToTarget({ maps, fromRev, toRev, aligned }: BookRevisionIntake): boolean {
	return aligned ? maps.length === 1 && toRev >= fromRev : maps.length === toRev - fromRev;
}

/** One map per step for a device row: an aligned map spans every step, so the later ones keep each word. */
function deviceMaps(
	intake: BookRevisionIntake,
	wordCount: number,
): readonly (readonly EqualRun[])[] {
	if (!intake.aligned) return intake.maps;
	const identity = identityMap(wordCount);
	const later = Array.from(
		{ length: Math.max(0, intake.toRev - intake.fromRev - 1) },
		() => identity,
	);
	return [...intake.maps, ...later];
}

/**
 * Looks up, by their text, highlights a pull brought that the server's remap
 * snapped (`anchorSnapped`): the same re-find an intake does for the device's own.
 */
export async function refindPulledHighlights(bookId: string, ids: string[]): Promise<void> {
	if (ids.length === 0) return;
	const [book] = await db
		.select({ tokenizerVersion: books.tokenizerVersion })
		.from(books)
		.where(eq(books.id, bookId));
	const index = book ? await loadBookWordIndex(bookId) : null;
	if (!book || !index) return;
	const version = tokenizerVersionOf(book.tokenizerVersion);
	const rows = [];
	for (let i = 0; i < ids.length; i += MAX_BOUND_PARAMS - 1) {
		const chunk = ids.slice(i, i + MAX_BOUND_PARAMS - 1);
		rows.push(
			...(await db
				.select({ id: highlights.id, text: highlights.text, ...rangeColumns })
				.from(highlights)
				.where(and(eq(highlights.bookId, bookId), inArray(highlights.id, chunk)))),
		);
	}
	const refinds: Refinds = { lost: [], foundIds: [], shifted: [] };
	for (const h of rows) {
		const found = refindHighlightRange(index, h.text, version, h);
		if (!found) {
			refinds.lost.push({ id: h.id, startWord: h.startWord, endWord: h.endWord });
			continue;
		}
		refinds.foundIds.push(h.id);
		if (found.startWord === h.startWord && found.endWord === h.endWord) continue;
		await db
			.update(highlights)
			.set({
				startWord: wordPos(found.startWord),
				endWord: wordPos(found.endWord),
				updatedAt: Date.now(),
			})
			.where(eq(highlights.id, h.id));
	}
	recordRefind(refinds.lost, refinds.foundIds);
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
	const markup = intake.markup ?? null;
	const fitsOneChunk =
		intake.content.length <= LONG_TEXT_CHUNK &&
		(wordIndexJson?.length ?? 0) <= LONG_TEXT_CHUNK &&
		(markup?.length ?? 0) <= LONG_TEXT_CHUNK;
	await tx
		.update(bookContent)
		.set({
			content: fitsOneChunk ? intake.content : "",
			wordIndex: fitsOneChunk || wordIndexJson === null ? wordIndexJson : "",
			markup: fitsOneChunk || markup === null ? markup : "",
			chapters: intake.chapters,
			linkRanges: intake.linkRanges,
			imageAnchors,
			// The report describes the imported file, which this revision's text no longer is.
			importReport: null,
		})
		.where(eq(bookContent.bookId, intake.bookId));
	if (fitsOneChunk) return;
	const exec = longTextExecutor(tx);
	await appendLongText(
		exec,
		bookContent,
		bookContent.content,
		bookContent.bookId,
		intake.bookId,
		intake.content,
	);
	if (markup !== null) {
		await appendLongText(
			exec,
			bookContent,
			bookContent.markup,
			bookContent.bookId,
			intake.bookId,
			markup,
		);
	}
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

function longTextExecutor(tx: AppDatabase): LongTextExecutor {
	return {
		run: (q) => tx.run(q),
		get: (q) => tx.get(q) as Promise<unknown[] | undefined>,
	};
}

/** A later revision that keeps the text, as a pull delivers it or the styling step makes it. */
export type IdentityRevisionIntake = {
	bookId: string;
	fromRev: number;
	toRev: number;
	/** Serialized book format markup of `toRev`; null clears it, left out the row keeps its own. */
	markup?: string | null;
	/** Contents of `toRev` as JSON; null clears it, left out the row keeps its own. */
	chapters?: string | null;
	/** The local importer made the markup; left out, the row keeps its version. */
	importerVersion?: number;
};

/**
 * Moves a book to a revision with the same text, or gives its revision new
 * markup when `toRev` is `fromRev`: no word changes, so every anchor stays and
 * a device holding the text keeps it without a re-send. False, and nothing
 * written, when the book is gone or holds another revision.
 */
export async function takeInIdentityRevision(intake: IdentityRevisionIntake): Promise<boolean> {
	if (intake.toRev < intake.fromRev) return false;
	const { markup, chapters } = intake;
	return writeTransaction(async (tx) => {
		const [book] = await tx
			.select({ contentRev: books.contentRev, deleted: books.deleted, wordCount: books.wordCount })
			.from(books)
			.where(eq(books.id, intake.bookId));
		if (!book || book.deleted || book.contentRev !== intake.fromRev) return false;
		// Before the row moves, so a save the reader makes at `fromRev` meanwhile still lands.
		recordSameTextRevision(intake.bookId, intake.fromRev, intake.toRev);
		await tx
			.update(books)
			.set({
				contentRev: intake.toRev,
				...(intake.importerVersion !== undefined && { importerVersion: intake.importerVersion }),
			})
			.where(eq(books.id, intake.bookId));
		if (chapters !== undefined) {
			await tx.update(bookContent).set({ chapters }).where(eq(bookContent.bookId, intake.bookId));
		}
		if (markup !== undefined) {
			const fits = (markup?.length ?? 0) <= LONG_TEXT_CHUNK;
			await tx
				.update(bookContent)
				.set({ markup: fits || markup === null ? markup : "" })
				.where(eq(bookContent.bookId, intake.bookId));
			if (!fits && markup !== null) {
				await appendLongText(
					longTextExecutor(tx),
					bookContent,
					bookContent.markup,
					bookContent.bookId,
					intake.bookId,
					markup,
				);
			}
		}
		await advanceDeviceBookRevisionsIdentically(
			tx,
			intake.bookId,
			intake.fromRev,
			intake.toRev,
			identityMap(book.wordCount),
		);
		return true;
	});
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

type Refinds = {
	lost: (WordRange & { id: string })[];
	foundIds: string[];
	shifted: { id: string; from: WordRange; to: WordRange }[];
};

async function shiftAnchors(
	tx: AppDatabase,
	bookId: string,
	shift: RevisionTranslator,
	refind: (text: string | null, near: WordRange) => WordRange | null,
	refinds: Refinds,
): Promise<void> {
	const at = (p: number) => wordPos(shift(p).position);

	const marks = await tx
		.select({ id: highlights.id, text: highlights.text, ...rangeColumns })
		.from(highlights)
		.where(eq(highlights.bookId, bookId));
	const corrected: string[] = [];
	await updateEach(
		tx,
		highlights,
		highlights.id,
		rangeColumns,
		marks.map((h) => {
			const { anchorSnapped, ...moved } = shiftedRange(shift, h);
			const found = anchorSnapped ? refind(h.text, moved) : null;
			if (anchorSnapped && !found) refinds.lost.push({ id: h.id, ...moved });
			if (!anchorSnapped) refinds.shifted.push({ id: h.id, from: h, to: moved });
			if (!found) return { id: h.id, from: h, to: moved };
			refinds.foundIds.push(h.id);
			const to = { ...found, startCharInWord: h.startCharInWord, endCharInWord: h.endCharInWord };
			if ((Object.keys(to) as (keyof typeof to)[]).some((k) => to[k] !== moved[k])) {
				corrected.push(h.id);
			}
			return { id: h.id, from: h, to };
		}),
	);
	// A re-found range corrects the server's snapped one, so it has to win the next push.
	const now = Date.now();
	for (let i = 0; i < corrected.length; i += MAX_BOUND_PARAMS - 1) {
		await tx
			.update(highlights)
			.set({ updatedAt: now })
			.where(inArray(highlights.id, corrected.slice(i, i + MAX_BOUND_PARAMS - 1)));
	}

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
