import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { catalogBooks, catalogCoverCache } from "../db/schema.js";
import type { CoverStore } from "./cover-cache.js";

export function pgCoverStore(db: Db): CoverStore {
	return {
		async lookup(bookId) {
			const [row] = await db
				.select({
					coverUrl: catalogBooks.coverUrl,
					cachedUrl: catalogCoverCache.coverUrl,
					contentType: catalogCoverCache.contentType,
					bytes: catalogCoverCache.bytes,
					fetchedAt: catalogCoverCache.fetchedAt,
				})
				.from(catalogBooks)
				.leftJoin(catalogCoverCache, eq(catalogCoverCache.bookId, catalogBooks.id))
				.where(eq(catalogBooks.id, bookId))
				.limit(1);
			if (!row) return null;
			const { cachedUrl, contentType, bytes, fetchedAt } = row;
			const cached =
				cachedUrl && contentType && bytes && fetchedAt
					? { coverUrl: cachedUrl, contentType, bytes: new Uint8Array(bytes), fetchedAt }
					: null;
			return { coverUrl: row.coverUrl, cached };
		},

		async put(bookId, cover) {
			const values = {
				coverUrl: cover.coverUrl,
				contentType: cover.contentType,
				bytes: Buffer.from(cover.bytes.buffer, cover.bytes.byteOffset, cover.bytes.byteLength),
				byteSize: cover.bytes.byteLength,
				fetchedAt: cover.fetchedAt,
			};
			await db
				.insert(catalogCoverCache)
				.values({ bookId, ...values })
				.onConflictDoUpdate({ target: catalogCoverCache.bookId, set: values });
		},

		async totalBytes() {
			const [row] = await db
				.select({ total: sql<string>`coalesce(sum(${catalogCoverCache.byteSize}), 0)` })
				.from(catalogCoverCache);
			return Number(row?.total ?? 0);
		},
	};
}
