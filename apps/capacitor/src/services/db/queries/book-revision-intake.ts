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
import { and, eq } from "drizzle-orm";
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
	for (const h of marks) {
		const moved = shiftedRange(shift, h);
		await tx
			.update(highlights)
			.set({
				startWord: wordPos(moved.startWord),
				startCharInWord: moved.startCharInWord,
				endWord: wordPos(moved.endWord),
				endCharInWord: moved.endCharInWord,
			})
			.where(eq(highlights.id, h.id));
	}

	const marked = await tx
		.select({ id: bookmarks.id, word: bookmarks.word })
		.from(bookmarks)
		.where(and(eq(bookmarks.bookId, bookId), eq(bookmarks.deleted, false)));
	for (const b of marked) {
		await tx
			.update(bookmarks)
			.set({ word: at(b.word) })
			.where(eq(bookmarks.id, b.id));
	}

	const sittings = await tx
		.select({
			id: readingSessions.id,
			startWord: readingSessions.startWord,
			endWord: readingSessions.endWord,
			furthestWord: readingSessions.furthestWord,
		})
		.from(readingSessions)
		.where(eq(readingSessions.bookId, bookId));
	for (const s of sittings) {
		const moved = shiftedSession(shift, s);
		await tx
			.update(readingSessions)
			.set({
				startWord: wordPos(moved.startWord),
				endWord: wordPos(moved.endWord),
				furthestWord: moved.furthestWord == null ? null : wordPos(moved.furthestWord),
			})
			.where(eq(readingSessions.id, s.id));
	}

	const goals = await tx
		.select({
			id: readingGoals.id,
			startWord: readingGoals.startWord,
			planStartWord: readingGoals.planStartWord,
		})
		.from(readingGoals)
		.where(and(eq(readingGoals.bookId, bookId), eq(readingGoals.deleted, false)));
	for (const g of goals) {
		await tx
			.update(readingGoals)
			.set({ startWord: at(g.startWord), planStartWord: at(g.planStartWord) })
			.where(eq(readingGoals.id, g.id));
	}
}

const rangeColumns = {
	startWord: highlights.startWord,
	startCharInWord: highlights.startCharInWord,
	endWord: highlights.endWord,
	endCharInWord: highlights.endCharInWord,
};
