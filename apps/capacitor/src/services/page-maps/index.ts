import { queries } from "../db/queries";
import { getPageMapRow, putPageMapRow } from "../db/queries/page-maps";
import type { Book, BookPageMap } from "../db/schema";
import { assertPageMap, type PageLinkStatus, type PageMap } from "./build";
import { buildPageMapOffThread } from "./off-thread";

export type { PageMap } from "./build";

type MapKey = Pick<BookPageMap, "sourceSha256" | "contentRev" | "tokenizerVersion">;
type KeyedBook = Pick<Book, "originalSha256" | "filePath" | "contentRev" | "tokenizerVersion">;

const SHA256_NAME = /(?:^|\/)([0-9a-f]{64})\.[^/]+$/;

/**
 * What a map was built from: the stored file, the text's revision and the tokenizer its words are counted with.
 * A stored original is named by its hash, so a file whose fingerprint is filled in later keeps its key.
 */
export function pageMapKeyOf(book: KeyedBook): MapKey {
	return {
		sourceSha256: book.originalSha256 ?? book.filePath?.match(SHA256_NAME)?.[1] ?? "",
		contentRev: book.contentRev,
		tokenizerVersion: book.tokenizerVersion,
	};
}

function isSameKey(a: MapKey, b: MapKey): boolean {
	return (
		a.sourceSha256 === b.sourceSha256 &&
		a.contentRev === b.contentRev &&
		a.tokenizerVersion === b.tokenizerVersion
	);
}

/** The book's map if one was built from what the book is now; null when there is none, it is stale or it does not hold. */
export async function currentPageMap(
	book: KeyedBook & Pick<Book, "id" | "wordCount">,
): Promise<PageMap | null> {
	const row = await getPageMapRow(book.id);
	if (!row || !isSameKey(row, pageMapKeyOf(book))) return null;
	try {
		const map = {
			starts: JSON.parse(row.starts) as (number | null)[],
			status: JSON.parse(row.pageStatus) as PageLinkStatus[],
		};
		if (!Array.isArray(map.starts) || !Array.isArray(map.status)) return null;
		assertPageMap(map, book.wordCount);
		return map;
	} catch {
		return null;
	}
}

/**
 * Links the book's pages to its words from `leads` and stores the map. Writes
 * nothing else: no position, no stats. Returns null, storing nothing, when the
 * book has no text or its text or file changed while the map was being built.
 */
export function buildPageMapFor(bookId: string, leads: string[]): Promise<PageMap | null> {
	const running = building.get(bookId);
	if (running) return running;
	const build = buildAndStore(bookId, leads).finally(() => building.delete(bookId));
	building.set(bookId, build);
	return build;
}

const building = new Map<string, Promise<PageMap | null>>();

async function buildAndStore(bookId: string, leads: string[]): Promise<PageMap | null> {
	const book = await queries.getBook(bookId);
	const content = book && !book.deleted ? (await queries.getBookContent(bookId))?.content : null;
	if (!book || !content) return null;
	const key = pageMapKeyOf(book);
	const map = await buildPageMapOffThread({
		content,
		tokenizerVersion: book.tokenizerVersion,
		leads,
	});
	const now = await queries.getBook(bookId);
	if (!now || now.deleted || !isSameKey(pageMapKeyOf(now), key)) return null;
	await putPageMapRow({
		bookId,
		...key,
		starts: JSON.stringify(map.starts),
		pageStatus: JSON.stringify(map.status),
		builtAt: Date.now(),
	});
	return map;
}
