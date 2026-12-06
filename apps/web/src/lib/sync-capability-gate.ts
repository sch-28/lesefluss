import { canReceiveBook, STORAGE_COPIES_CAPABILITY } from "@lesefluss/core";
import { eq } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { syncBooks } from "~/db/schema";
import { storageCopyPlaces } from "~/lib/social/page-book-copy";

type GatedBook = {
	bookId: string;
	originUserId: string;
	tokenizerVersion?: number | null;
	contentRev?: number | null;
	textRev?: number | null;
	positionUnit?: string | null;
};

/** Whose pull it is, and which of their books are storage copies (`storageCopyPlaces`). */
export type GateView = { viewerId: string; storagePlaces: ReadonlyMap<string, unknown> };

/** The one rule for which of these books a client with these capabilities may not receive. */
export function withheldFrom(
	books: GatedBook[],
	capabilities: ReadonlySet<string>,
	view: GateView,
): Set<string> {
	return new Set(
		books
			.filter(
				(b) =>
					!canReceiveBook(b, capabilities, {
						viewerId: view.viewerId,
						originUserId: b.originUserId,
						hasStoragePlace: view.storagePlaces.has(b.bookId),
					}),
			)
			.map((b) => b.bookId),
	);
}

/**
 * The storage places the gate needs for this client: none when it reads
 * storage copies, since then no place can withhold a book.
 */
async function gateStoragePlaces(
	exec: DbExecutor,
	userId: string,
	capabilities: ReadonlySet<string>,
	now: Date,
): Promise<ReadonlyMap<string, unknown>> {
	if (capabilities.has(STORAGE_COPIES_CAPABILITY)) return new Map();
	return storageCopyPlaces(exec, userId, now);
}

/**
 * The account's books withheld from this client. Such a client never learns
 * they exist, so a push from it must not read their missing highlights or
 * glossary entries as deletions either.
 */
export async function withheldBookIds(
	exec: DbExecutor,
	userId: string,
	capabilities: ReadonlySet<string>,
	now = new Date(),
): Promise<Set<string>> {
	const rows = await exec
		.select({
			bookId: syncBooks.bookId,
			originUserId: syncBooks.originUserId,
			tokenizerVersion: syncBooks.tokenizerVersion,
			contentRev: syncBooks.contentRev,
			textRev: syncBooks.textRev,
			positionUnit: syncBooks.positionUnit,
		})
		.from(syncBooks)
		.where(eq(syncBooks.userId, userId));
	const storagePlaces = await gateStoragePlaces(exec, userId, capabilities, now);
	return withheldFrom(rows, capabilities, { viewerId: userId, storagePlaces });
}
