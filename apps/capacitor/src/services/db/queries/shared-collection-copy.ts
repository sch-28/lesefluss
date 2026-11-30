import {
	COLLECTION_ENTRIES_PUSH_MAX,
	COLLECTION_ENTRY_TITLE_MAX,
	COLLECTION_NAME_MAX,
} from "@lesefluss/core";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { randomSessionId } from "../../../utils/random-id";
import { serverNow } from "../../sync/server-clock";
import { db, writeTransaction } from "../index";
import {
	books,
	type CollectionEntry,
	collectionBooks,
	collectionEntries,
	collections,
} from "../schema";

// 14 bound columns per entry row stays under SQLite's 999 parameters.
const CHUNK_SIZE = 50;

/** One place of a shared list on this device: the reader's own book, or none. */
export type SharedCopyPlace = { title: string; number: number | null; bookId: string | null };

/** The file hashes of the reader's own books, to match a shared list against. */
export async function getBookFileHashes(): Promise<{ id: string; sourceSha256: string }[]> {
	const rows = await db
		.select({ id: books.id, sourceSha256: books.sourceSha256 })
		.from(books)
		.where(and(eq(books.deleted, false), isNotNull(books.sourceSha256)));
	return rows.flatMap((r) => (r.sourceSha256 ? [{ id: r.id, sourceSha256: r.sourceSha256 }] : []));
}

/** Which of these collections the reader deleted on this device or another. */
export async function getDeletedCollectionIds(ids: readonly string[]): Promise<string[]> {
	if (ids.length === 0) return [];
	const rows = await db
		.select({ id: collections.id })
		.from(collections)
		.where(and(inArray(collections.id, [...ids]), eq(collections.deleted, true)));
	return rows.map((r) => r.id);
}

/** Which of these collections are in the library on this device. */
export async function getLiveCollectionIds(ids: readonly string[]): Promise<string[]> {
	if (ids.length === 0) return [];
	const rows = await db
		.select({ id: collections.id })
		.from(collections)
		.where(and(inArray(collections.id, [...ids]), eq(collections.deleted, false)));
	return rows.map((r) => r.id);
}

/** The copy's places still without a book, and the books already in it. */
export async function getSharedCopyGaps(collectionId: string): Promise<{
	entries: { id: string; title: string; seriesIndex: number | null; position: number | null }[];
	memberIds: string[];
}> {
	const [entries, members] = await Promise.all([
		db
			.select({
				id: collectionEntries.id,
				title: collectionEntries.title,
				seriesIndex: collectionEntries.seriesIndex,
				position: collectionEntries.position,
			})
			.from(collectionEntries)
			.innerJoin(collections, eq(collections.id, collectionEntries.collectionId))
			.where(
				and(
					eq(collectionEntries.collectionId, collectionId),
					eq(collectionEntries.deleted, false),
					eq(collections.deleted, false),
				),
			),
		db
			.select({ bookId: collectionBooks.bookId })
			.from(collectionBooks)
			.where(
				and(eq(collectionBooks.collectionId, collectionId), eq(collectionBooks.deleted, false)),
			),
	]);
	return { entries, memberIds: members.map((m) => m.bookId) };
}

/**
 * Writes a shared list as the ordered collection `collectionId`, in one
 * transaction. A new collection takes `name`; an existing one keeps its name and
 * picture and has its places replaced by the list's. A copy the reader deleted
 * is not brought back.
 */
export async function writeSharedCollectionCopy(
	collectionId: string,
	name: string,
	places: readonly SharedCopyPlace[],
	now = serverNow(),
): Promise<void> {
	const trimmed = name.trim().slice(0, COLLECTION_NAME_MAX);
	if (!trimmed) throw new Error("Collection name is empty");
	await writeTransaction(async (tx) => {
		const [existing] = await tx
			.select({ deleted: collections.deleted })
			.from(collections)
			.where(eq(collections.id, collectionId));
		if (existing?.deleted) throw new Error("SHARED_COPY_GONE");

		const usedBooks = new Set<string>();
		const members: { bookId: string; seriesIndex: number | null; position: number }[] = [];
		const entries: CollectionEntry[] = [];
		places.forEach((place, position) => {
			if (place.bookId && !usedBooks.has(place.bookId)) {
				usedBooks.add(place.bookId);
				members.push({ bookId: place.bookId, seriesIndex: place.number, position });
				return;
			}
			const title = place.title.trim().slice(0, COLLECTION_ENTRY_TITLE_MAX);
			if (!title) return;
			entries.push({
				id: randomSessionId(),
				collectionId,
				title,
				author: null,
				bookSeriesName: null,
				bookSeriesNumber: null,
				bookSeriesVolume: null,
				seriesIndex: place.number,
				position,
				sourceSha256: null,
				linkedBookId: null,
				deleted: false,
				createdAt: now,
				updatedAt: now,
			});
		});

		// A push carries the newest COLLECTION_ENTRIES_PUSH_MAX entry rows, tombstones
		// included; rows past it would never reach another device.
		// An update writes into the copy's entry rows: tombstones count against the
		// cap for good, so replacing every row would use the cap up apply by apply.
		const reusable = existing
			? await tx
					.select({ id: collectionEntries.id })
					.from(collectionEntries)
					.where(
						and(
							eq(collectionEntries.collectionId, collectionId),
							eq(collectionEntries.deleted, false),
						),
					)
					.orderBy(collectionEntries.position)
			: [];
		const rewritten = entries.slice(0, reusable.length);
		const added = entries.slice(reusable.length);
		const surplus = reusable.slice(entries.length);
		const [stored] = await tx
			.select({ count: sql<number>`count(*)`.as("count") })
			.from(collectionEntries);
		if ((stored?.count ?? 0) + added.length > COLLECTION_ENTRIES_PUSH_MAX)
			throw new Error("COLLECTION_ENTRIES_FULL");

		if (!existing) {
			const [last] = await tx
				.select({ sortOrder: collections.sortOrder })
				.from(collections)
				.where(eq(collections.deleted, false))
				.orderBy(sql`${collections.sortOrder} DESC`)
				.limit(1);
			await tx.insert(collections).values({
				id: collectionId,
				name: trimmed,
				sortOrder: (last?.sortOrder ?? 0) + 1,
				ordered: true,
				seriesKey: null,
				view: null,
				display: null,
				description: null,
				coverBookId: null,
				coverImage: null,
				deleted: false,
				createdAt: now,
				updatedAt: now,
			});
		} else {
			await tx
				.update(collectionBooks)
				.set({ deleted: true, updatedAt: now })
				.where(
					and(eq(collectionBooks.collectionId, collectionId), eq(collectionBooks.deleted, false)),
				);
			for (const [i, entry] of rewritten.entries()) {
				await tx
					.update(collectionEntries)
					.set({
						title: entry.title,
						seriesIndex: entry.seriesIndex,
						position: entry.position,
						sourceSha256: null,
						linkedBookId: null,
						updatedAt: now,
					})
					.where(eq(collectionEntries.id, reusable[i]?.id ?? ""));
			}
			for (let i = 0; i < surplus.length; i += CHUNK_SIZE) {
				await tx
					.update(collectionEntries)
					.set({ deleted: true, updatedAt: now })
					.where(
						inArray(
							collectionEntries.id,
							surplus.slice(i, i + CHUNK_SIZE).map((row) => row.id),
						),
					);
			}
		}
		for (let i = 0; i < members.length; i += CHUNK_SIZE) {
			await tx
				.insert(collectionBooks)
				.values(
					members
						.slice(i, i + CHUNK_SIZE)
						.map((m) => ({ collectionId, ...m, deleted: false, updatedAt: now })),
				)
				.onConflictDoUpdate({
					target: [collectionBooks.collectionId, collectionBooks.bookId],
					set: {
						seriesIndex: sql`excluded.series_index`,
						position: sql`excluded.position`,
						deleted: false,
						updatedAt: now,
					},
				});
		}
		for (let i = 0; i < added.length; i += CHUNK_SIZE) {
			await tx.insert(collectionEntries).values(added.slice(i, i + CHUNK_SIZE));
		}
	});
}
