import {
	type PositionUnit,
	type SyncBook,
	type SyncResponseBook,
	unitOf,
	wordPos,
} from "@lesefluss/core";
import type { Book, NewBook } from "../db/schema";

/** Revision of the server's reader-editable fields. A row last written by a
 *  client that pre-dates the column has none, so fall back to the row revision. */
export function serverMetadataStamp(serverBook: SyncBook): number {
	return serverBook.metadataUpdatedAt ?? serverBook.updatedAt;
}

/**
 * A server position past the end of the text it would land in. It is not
 * taken, and not clamped either: a clamp would invent a place the reader never
 * was. Equal to the word count still counts as the end of the book.
 */
export function positionPastText(local: Book, serverBook: SyncBook): boolean {
	const wordCount = serverBook.wordCount ?? local.wordCount;
	return wordCount > 0 && serverBook.wordPosition > wordCount;
}

/**
 * The server's finish when this device should take it, else null. Independent
 * of the position revision: a finish (or its undo) does not move the place. A
 * newer finish revision wins, a cleared finish included; at the same revision a
 * finish this device lacks is still a fact.
 */
export function finishToAdopt(
	local: Pick<Book, "finishedAt" | "finishedUpdatedAt">,
	serverBook: Pick<SyncBook, "finishedAt" | "finishedUpdatedAt">,
): { finishedAt: number | null; finishedUpdatedAt: number } | null {
	const finishedAt = serverBook.finishedAt ?? null;
	const finishedUpdatedAt = serverBook.finishedUpdatedAt ?? 0;
	const isNewer = finishedUpdatedAt > local.finishedUpdatedAt;
	const fillsMissing =
		finishedUpdatedAt === local.finishedUpdatedAt && finishedAt != null && local.finishedAt == null;
	if (!isNewer && !fillsMissing) return null;
	if (finishedAt === local.finishedAt && finishedUpdatedAt === local.finishedUpdatedAt) return null;
	return { finishedAt, finishedUpdatedAt };
}

/** Every column a merge can write; `applyBookMerge` guards each by its own stamp. */
export type BookMergeUpdate = Partial<
	Pick<
		NewBook,
		| "addedAt"
		| "wordPosition"
		| "updatedAt"
		| "lastRead"
		| "wordCount"
		| "metadataUpdatedAt"
		| "title"
		| "author"
		| "description"
		| "language"
		| "status"
		| "rating"
		| "review"
		| "tags"
		| "hideFromProfile"
		| "seriesUpdatedAt"
		| "seriesName"
		| "seriesIndex"
		| "seriesVolume"
		| "positionUnit"
		| "sourceSha256"
		| "sourceReplaced"
		| "originalFormat"
		| "pageOptions"
		| "pageOptionsUpdatedAt"
		| "customCoverUpdatedAt"
		| "sourceConnectorId"
		| "sourcePath"
		| "placeUpdatedAt"
	> & { customCover: string | null }
>;

/**
 * The unit the local row counts in once the server's entry is merged, by the
 * server's rule: "page" is sticky, and a word row becomes a page book only
 * while it holds no text. A server without the field counts words.
 */
export function unitAfterMerge(local: Book, serverBook: SyncBook): PositionUnit {
	if (unitOf(local) === "page") return "page";
	return serverBook.positionUnit === "page" && local.size === 0 ? "page" : "word";
}

/** The page-book fields and the picked cover a merge writes, each on its own rule and never on the position's stamp. */
function pageBookMergeUpdate(local: Book, serverBook: SyncResponseBook): BookMergeUpdate {
	const update: BookMergeUpdate = {};
	if (unitAfterMerge(local, serverBook) !== unitOf(local)) update.positionUnit = "page";
	if (!local.sourceSha256 && !local.sourceReplaced && serverBook.sourceSha256) {
		update.sourceSha256 = serverBook.sourceSha256;
	}
	if (!local.originalFormat && serverBook.originalFormat) {
		update.originalFormat = serverBook.originalFormat;
	}
	// A pair: a path means nothing under another connection. A newer move
	// re-points or clears it; otherwise it is set once, at import, and never
	// after a move (a cleared pair stays cleared). A copy's
	// place is its owner's and lives in the copy fields (`copyPlaceOf`).
	if (
		!local.isCopy &&
		!serverBook.isCopy &&
		serverBook.placeUpdatedAt != null &&
		serverBook.placeUpdatedAt > local.placeUpdatedAt
	) {
		const placed = !!serverBook.sourceConnectorId && !!serverBook.sourcePath;
		update.sourceConnectorId = placed ? (serverBook.sourceConnectorId ?? null) : null;
		update.sourcePath = placed ? (serverBook.sourcePath ?? null) : null;
		update.placeUpdatedAt = serverBook.placeUpdatedAt;
	} else if (
		!local.isCopy &&
		!serverBook.isCopy &&
		!local.sourceConnectorId &&
		local.placeUpdatedAt === 0 &&
		serverBook.sourceConnectorId &&
		serverBook.sourcePath
	) {
		update.sourceConnectorId = serverBook.sourceConnectorId;
		update.sourcePath = serverBook.sourcePath;
	}
	if (
		serverBook.pageOptionsUpdatedAt != null &&
		serverBook.pageOptionsUpdatedAt > local.pageOptionsUpdatedAt
	) {
		update.pageOptions = serverBook.pageOptions ? JSON.stringify(serverBook.pageOptions) : null;
		update.pageOptionsUpdatedAt = serverBook.pageOptionsUpdatedAt;
	}
	if (
		serverBook.customCoverUpdatedAt != null &&
		serverBook.customCoverUpdatedAt > local.customCoverUpdatedAt
	) {
		update.customCover = serverBook.customCover ?? null;
		update.customCoverUpdatedAt = serverBook.customCoverUpdatedAt;
	}
	return update;
}

/**
 * Another device took on a file replaced in the storage. The server takes a
 * page count at any revision, so a push from a device that had not pulled yet
 * can put the old one back for a while: until this device took a new file on,
 * another count at the revision it holds is news too. The fingerprint is the
 * old file's then, unless that file is kept here.
 */
function replacedPagesUpdate(
	local: Book,
	serverBook: SyncResponseBook,
	sameUnit: boolean,
): BookMergeUpdate {
	const wordCount = serverBook.wordCount ?? 0;
	const isNews =
		serverBook.updatedAt > local.updatedAt ||
		(serverBook.updatedAt === local.updatedAt && !local.sourceReplaced);
	if (
		!sameUnit ||
		unitOf(local) !== "page" ||
		wordCount <= 0 ||
		local.wordCount <= 0 ||
		wordCount === local.wordCount ||
		!isNews ||
		positionPastText(local, serverBook)
	)
		return {};
	return { wordCount, sourceReplaced: true, ...(!local.filePath && { sourceSha256: null }) };
}

/**
 * What to write locally when the server's copy of a book we already have is the
 * newer one, or null when it isn't. Pure so the merge rules can be tested
 * without a database.
 *
 * Three independent gates. `updatedAt` is the reading position's revision, which
 * is what every released build takes it to mean, so the position merges on it
 * exactly as before. The reader-editable fields merge on `metadataUpdatedAt`,
 * which is the only stamp an edit moves; that separation is what keeps an older
 * build from mistaking a rating for reading and discarding a newer position. The
 * add date merges on no stamp at all, being a fact rather than a revision: the
 * earliest wins, so a device that restored the library and stamped itself into
 * the date recovers the original from one that still holds it.
 *
 * `undefined` on a metadata field means the pushing client pre-dates that
 * column and is not claiming anything about it; `null` means the reader cleared
 * it. Only the second is written.
 */
export function buildBookMergeUpdate(
	local: Book,
	serverBook: SyncResponseBook,
): BookMergeUpdate | null {
	// A position counted in the other unit is never taken, in either direction.
	const sameUnit = (serverBook.positionUnit ?? "word") === unitAfterMerge(local, serverBook);
	const positionIsNewer =
		sameUnit && serverBook.updatedAt > local.updatedAt && !positionPastText(local, serverBook);
	const metadataIsNewer = serverMetadataStamp(serverBook) > local.metadataUpdatedAt;
	// A server row no series-aware client wrote has no series revision: keep ours.
	const seriesIsNewer =
		serverBook.seriesUpdatedAt != null && serverBook.seriesUpdatedAt > local.seriesUpdatedAt;
	const earlierAddedAt =
		serverBook.addedAt != null && serverBook.addedAt < local.addedAt ? serverBook.addedAt : null;
	// A row still at 0 never counted its words (books imported before v1.4.0), so
	// another device's count is welcome whatever the stamps say.
	const missingWordCount =
		sameUnit && local.wordCount === 0 && serverBook.wordCount != null && serverBook.wordCount > 0
			? serverBook.wordCount
			: null;
	const replacedPages = replacedPagesUpdate(local, serverBook, sameUnit);
	const pageFields = { ...pageBookMergeUpdate(local, serverBook), ...replacedPages };
	if (
		!positionIsNewer &&
		!metadataIsNewer &&
		!seriesIsNewer &&
		earlierAddedAt == null &&
		missingWordCount == null &&
		Object.keys(pageFields).length === 0
	)
		return null;

	const update: BookMergeUpdate = { ...pageFields };
	if (earlierAddedAt != null) update.addedAt = earlierAddedAt;
	if (missingWordCount) update.wordCount = missingWordCount;
	if (positionIsNewer) {
		update.wordPosition = wordPos(serverBook.wordPosition);
		update.updatedAt = serverBook.updatedAt;
		// Never backwards: `commitChapter` moves `lastRead` without the position,
		// so the server's stamp can trail ours, and a regression here re-sorts the
		// library (`getBooks` orders by `lastRead desc`).
		update.lastRead = Math.max(local.lastRead ?? 0, serverBook.updatedAt);
		// Refresh wordCount when the server has a definitive value so
		// chapter/highlight bounds derived from it stay coherent. Skipping
		// this leaves local count stale after a server-side content refresh.
		if (serverBook.wordCount != null && serverBook.wordCount !== local.wordCount) {
			update.wordCount = serverBook.wordCount;
		}
	}
	if (seriesIsNewer) {
		update.seriesUpdatedAt = serverBook.seriesUpdatedAt ?? undefined;
		update.seriesName = serverBook.seriesName ?? null;
		update.seriesIndex = serverBook.seriesIndex ?? null;
		if (serverBook.seriesVolume !== undefined) update.seriesVolume = serverBook.seriesVolume;
	}
	if (!metadataIsNewer) return update;
	update.metadataUpdatedAt = serverMetadataStamp(serverBook);
	if (serverBook.title !== local.title) update.title = serverBook.title;
	if (serverBook.author !== local.author) update.author = serverBook.author;
	if (serverBook.description !== undefined) update.description = serverBook.description;
	if (serverBook.language !== undefined) update.language = serverBook.language;
	if (serverBook.status !== undefined) update.status = serverBook.status;
	if (serverBook.rating !== undefined) update.rating = serverBook.rating;
	if (serverBook.review !== undefined) update.review = serverBook.review;
	if (serverBook.tags !== undefined) update.tags = serverBook.tags;
	if (serverBook.hideFromProfile !== undefined) update.hideFromProfile = serverBook.hideFromProfile;
	return update;
}
