import {
	BOOK_FORMAT_CAPABILITY,
	type BookMarkup,
	checkBookMarkup,
	type SyncBook,
	serializeBookMarkup,
} from "@lesefluss/core";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { syncBlobHolders, syncBooks } from "~/db/schema";
import type { BookOrigin } from "~/lib/origin";

/**
 * Markup is taken only from a client that declares `book-format:v1`, only with
 * the content it belongs to, and only as `checkBookMarkup` leaves it. Markup
 * that fails the check is dropped rather than failing the push, which would
 * stop the account's whole sync; the book keeps its text.
 */
export function admitMarkup(books: SyncBook[], capabilities: ReadonlySet<string>): SyncBook[] {
	const capable = capabilities.has(BOOK_FORMAT_CAPABILITY);
	return books.map((book) => {
		if (book.markup === undefined) return book;
		if (!capable || book.markup === null || book.content == null || book.seriesId)
			return { ...book, markup: undefined };
		const checked = checkBookMarkup(parseJson(book.markup), book.content);
		if (!checked.ok) {
			console.warn(`sync: dropped markup of ${book.bookId}: ${checked.reason}`);
			return { ...book, markup: undefined };
		}
		return { ...book, markup: serializeBookMarkup(checked.markup) };
	});
}

/**
 * A copy reads images through its origin's holders, so the images its holder
 * places are confined to those the origin book places or the holder uploaded
 * itself; any other anchor is left out. Without this a holder could name any
 * hash the owner holds and read it. Runs on admitted entries, whose markup is
 * already checked and serialized.
 */
export async function confineCopyImages(
	exec: DbExecutor,
	userId: string,
	books: SyncBook[],
	origins: ReadonlyMap<string, BookOrigin>,
): Promise<SyncBook[]> {
	const placing = books.filter((b) => b.markup?.includes('"imageAnchors"'));
	if (placing.length === 0) return books;
	const stored = await exec
		.select({
			bookId: syncBooks.bookId,
			originUserId: syncBooks.originUserId,
			originBookId: syncBooks.originBookId,
		})
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				inArray(
					syncBooks.bookId,
					placing.map((b) => b.bookId),
				),
			),
		);
	const storedOrigin = new Map(stored.map((r) => [r.bookId, r]));
	const held = new Map<string, { markup: BookMarkup; origin: BookOrigin }>();
	for (const book of placing) {
		const origin = storedOrigin.get(book.bookId) ?? origins.get(book.bookId);
		if (!origin || origin.originUserId === userId) continue;
		const markup = parseJson(book.markup ?? "") as BookMarkup | null;
		if (markup?.imageAnchors?.length) held.set(book.bookId, { markup, origin });
	}
	if (held.size === 0) return books;

	const wanted = [
		...new Set([...held.values()].flatMap((h) => h.markup.imageAnchors.map((a) => a.image))),
	];
	const own = await exec
		.select({ sha256: syncBlobHolders.sha256 })
		.from(syncBlobHolders)
		.where(and(eq(syncBlobHolders.userId, userId), inArray(syncBlobHolders.sha256, wanted)));
	const ownShas = new Set(own.map((r) => r.sha256));
	const originRows = await exec
		.select({
			userId: syncBooks.userId,
			bookId: syncBooks.bookId,
			images: sql<
				string[] | null
			>`jsonb_path_query_array(${syncBooks.markup}, '$.imageAnchors[*].image')`,
		})
		.from(syncBooks)
		.where(
			or(
				...[...held.values()].map(({ origin }) =>
					and(eq(syncBooks.userId, origin.originUserId), eq(syncBooks.bookId, origin.originBookId)),
				),
			),
		);
	const originImages = new Map(
		originRows.map((r) => [`${r.userId}\u0000${r.bookId}`, new Set(r.images ?? [])]),
	);

	return books.map((book) => {
		const entry = held.get(book.bookId);
		if (!entry) return book;
		const placed = originImages.get(
			`${entry.origin.originUserId}\u0000${entry.origin.originBookId}`,
		);
		const kept = entry.markup.imageAnchors.filter(
			(a) => ownShas.has(a.image) || placed?.has(a.image),
		);
		if (kept.length === entry.markup.imageAnchors.length) return book;
		console.warn(
			`sync: left out ${entry.markup.imageAnchors.length - kept.length} image(s) of copy ${book.bookId}`,
		);
		return { ...book, markup: serializeBookMarkup({ ...entry.markup, imageAnchors: kept }) };
	});
}

function parseJson(json: string): unknown {
	try {
		return JSON.parse(json);
	} catch {
		return null;
	}
}
