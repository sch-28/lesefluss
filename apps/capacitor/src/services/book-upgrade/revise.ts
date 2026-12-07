import { revisionContentHash } from "@lesefluss/core";
import { log } from "../../utils/log";
import { isBookTextHeld } from "../book-text-holds";
import { queries } from "../db/queries";
import type { Book } from "../db/schema";
import { pushRevision, type ReviseOutcome } from "../sync";
import { recordLocalRevision } from "../sync/local-revisions";
import { type BookRevise, takeInRevision } from "../sync/revise";
import { isSyncReady } from "../sync/session";

export type ReviseResult =
	| ReviseOutcome
	| { ok: false; reason: "offline" | "not-owner" | "reader-open" };

/**
 * Gives a book the new revision: through the server when this device syncs,
 * so the revision is the account's before any device counts in it; on this
 * device alone otherwise, at the same revision number, with a local record
 * the first pull after sign-in settles. Only the origin's owner revises a text.
 */
export async function reviseBook(revise: BookRevise): Promise<ReviseResult> {
	const book = await queries.getBook(revise.bookId);
	if (!book || book.deleted || book.contentRev !== revise.fromRev) {
		return { ok: false, reason: "unknown" };
	}
	if (book.isCopy) return { ok: false, reason: "not-owner" };
	// An open reader saves positions in the old text's words; a text change waits until it closes.
	if (!revise.keepsText && isBookTextHeld(revise.bookId)) {
		return { ok: false, reason: "reader-open" };
	}
	if (!(await isSyncReady())) {
		const fromHash = book.contentHash ?? (await textHashOf(book));
		if (!fromHash) return { ok: false, reason: "unknown" };
		// Before the text changes: the account may hold `fromRev` with the old text, and on
		// sign-in this goes up as its next revision. Without the record it never may change.
		const recorded = await recordLocalRevision(revise.bookId, {
			fromRev: revise.fromRev,
			fromHash,
			toHash: revise.contentHash,
			runs: revise.runs,
		}).catch((err) => {
			log.error("book-upgrade", `recording ${revise.bookId}'s revision failed:`, err);
			return null;
		});
		if (!recorded) return { ok: false, reason: "unknown" };
		try {
			const taken = await takeInRevision(revise, revise.fromRev).catch((err) => {
				log.error("book-upgrade", `revising ${revise.bookId} failed:`, err);
				return false;
			});
			if (taken) return { ok: true };
			await recorded.undo();
			return { ok: false, reason: "unknown" };
		} finally {
			recorded.done();
		}
	}
	try {
		return await pushRevision(revise);
	} catch (err) {
		log.warn("book-upgrade", `pushing a revision of ${revise.bookId} failed:`, err);
		return { ok: false, reason: "offline" };
	}
}

async function textHashOf(book: Book): Promise<string | null> {
	const content = await queries.getBookContent(book.id);
	return content ? revisionContentHash(content.content, book.tokenizerVersion) : null;
}
