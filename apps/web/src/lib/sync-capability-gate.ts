import { canReceiveBook } from "@lesefluss/core";
import { eq } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { syncBooks } from "~/db/schema";

type GatedBook = {
	bookId: string;
	tokenizerVersion?: number | null;
	contentRev?: number | null;
	textRev?: number | null;
	positionUnit?: string | null;
};

/** The one rule for which of these books a client with these capabilities may not receive. */
export function withheldFrom(books: GatedBook[], capabilities: ReadonlySet<string>): Set<string> {
	return new Set(books.filter((b) => !canReceiveBook(b, capabilities)).map((b) => b.bookId));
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
): Promise<Set<string>> {
	const rows = await exec
		.select({
			bookId: syncBooks.bookId,
			tokenizerVersion: syncBooks.tokenizerVersion,
			contentRev: syncBooks.contentRev,
			textRev: syncBooks.textRev,
			positionUnit: syncBooks.positionUnit,
		})
		.from(syncBooks)
		.where(eq(syncBooks.userId, userId));
	return withheldFrom(rows, capabilities);
}
