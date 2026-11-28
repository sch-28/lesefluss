import { COLLECTION_ENTRY_TITLE_MAX } from "@lesefluss/core";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { randomSessionId } from "../../../utils/random-id";
import { serverNow } from "../../sync/server-clock";
import { db } from "../index";
import {
	books,
	type Collection,
	type CollectionBook,
	type CollectionEntry,
	collectionBooks,
	collectionEntries,
	collections,
} from "../schema";

// 13 bound columns per row, or one id per IN list entry, stays under SQLite's 999 parameters.
const CHUNK_SIZE = 50;

export type NewCollectionEntry = {
	title: string;
	author?: string | null;
	bookSeriesName?: string | null;
	bookSeriesNumber?: number | null;
	seriesIndex?: number | null;
	position?: number | null;
	sourceSha256?: string | null;
};

export async function addCollectionEntry(
	collectionId: string,
	entry: NewCollectionEntry,
	now = serverNow(),
): Promise<CollectionEntry> {
	const title = entry.title.trim().slice(0, COLLECTION_ENTRY_TITLE_MAX);
	if (!title) throw new Error("Entry title is empty");
	const row: CollectionEntry = {
		id: randomSessionId(),
		collectionId,
		title,
		author: entry.author ?? null,
		bookSeriesName: entry.bookSeriesName ?? null,
		bookSeriesNumber: entry.bookSeriesNumber ?? null,
		seriesIndex: entry.seriesIndex ?? null,
		position: entry.position ?? null,
		sourceSha256: entry.sourceSha256 ?? null,
		linkedBookId: null,
		deleted: false,
		createdAt: now,
		updatedAt: now,
	};
	await db.insert(collectionEntries).values(row);
	return row;
}

export async function removeCollectionEntry(id: string, now = serverNow()): Promise<void> {
	await db
		.update(collectionEntries)
		.set({ deleted: true, updatedAt: now })
		.where(and(eq(collectionEntries.id, id), eq(collectionEntries.deleted, false)));
}

export type EntryOrder = { entryId: string; seriesIndex: number | null; position: number | null };

/** Writes #N and manual positions of a collection's entries, as `setMembershipOrder` does for books. */
export async function setEntryOrder(
	order: readonly EntryOrder[],
	now = serverNow(),
): Promise<void> {
	for (const { entryId, seriesIndex, position } of order) {
		await db
			.update(collectionEntries)
			.set({ seriesIndex, position, updatedAt: now })
			.where(eq(collectionEntries.id, entryId));
	}
}

/** Live entries in the members' order: #N, then manual position, then title. */
export async function getCollectionEntries(collectionId: string): Promise<CollectionEntry[]> {
	return db
		.select()
		.from(collectionEntries)
		.where(
			and(eq(collectionEntries.collectionId, collectionId), eq(collectionEntries.deleted, false)),
		)
		.orderBy(
			sql`${collectionEntries.seriesIndex} IS NULL`,
			asc(collectionEntries.seriesIndex),
			sql`${collectionEntries.position} IS NULL`,
			asc(collectionEntries.position),
			asc(collectionEntries.title),
			asc(collectionEntries.id),
		);
}

/** Entries of a collection deleted by sync stay live but can never link. */
export async function hasLiveCollectionEntries(): Promise<boolean> {
	const [row] = await db
		.select({ id: collectionEntries.id })
		.from(collectionEntries)
		.innerJoin(collections, eq(collections.id, collectionEntries.collectionId))
		.where(and(eq(collectionEntries.deleted, false), eq(collections.deleted, false)))
		.limit(1);
	return row !== undefined;
}

/** Every row, tombstones included, as with collections. */
export async function getAllCollectionEntriesForSync(): Promise<CollectionEntry[]> {
	return db.select().from(collectionEntries);
}

export async function upsertCollectionEntries(rows: CollectionEntry[]): Promise<void> {
	for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
		await db
			.insert(collectionEntries)
			.values(rows.slice(i, i + CHUNK_SIZE))
			.onConflictDoUpdate({
				target: collectionEntries.id,
				set: {
					collectionId: sql`excluded.collection_id`,
					title: sql`excluded.title`,
					author: sql`excluded.author`,
					bookSeriesName: sql`excluded.book_series_name`,
					bookSeriesNumber: sql`excluded.book_series_number`,
					seriesIndex: sql`excluded.series_index`,
					position: sql`excluded.position`,
					sourceSha256: sql`excluded.source_sha256`,
					linkedBookId: sql`excluded.linked_book_id`,
					deleted: sql`excluded.deleted`,
					createdAt: sql`excluded.created_at`,
					updatedAt: sql`excluded.updated_at`,
				},
				where: sql`${collectionEntries.updatedAt} < excluded.updated_at`,
			});
	}
}

export async function tombstoneEntriesOfCollection(
	collectionId: string,
	now = serverNow(),
): Promise<void> {
	await db
		.update(collectionEntries)
		.set({ deleted: true, updatedAt: now })
		.where(
			and(eq(collectionEntries.collectionId, collectionId), eq(collectionEntries.deleted, false)),
		);
}

export type EntryLinkBook = {
	id: string;
	addedAt: number;
	sourceSha256: string | null;
	seriesName: string | null;
	seriesIndex: number | null;
};

/** What `planEntryLinks` reads: live entries, their collections and memberships (tombstones too), and the live books that are not chapters. */
export async function getEntryLinkRows(): Promise<{
	entries: CollectionEntry[];
	collections: Collection[];
	memberships: CollectionBook[];
	books: EntryLinkBook[];
}> {
	const entries = await db
		.select()
		.from(collectionEntries)
		.where(eq(collectionEntries.deleted, false));
	if (entries.length === 0) return { entries, collections: [], memberships: [], books: [] };
	const ids = [...new Set(entries.map((e) => e.collectionId))];
	const owning: Collection[] = [];
	const memberships: CollectionBook[] = [];
	for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
		const slice = ids.slice(i, i + CHUNK_SIZE);
		owning.push(...(await db.select().from(collections).where(inArray(collections.id, slice))));
		memberships.push(
			...(await db
				.select()
				.from(collectionBooks)
				.where(inArray(collectionBooks.collectionId, slice))),
		);
	}
	const liveBooks = await db
		.select({
			id: books.id,
			addedAt: books.addedAt,
			sourceSha256: books.sourceSha256,
			seriesName: books.seriesName,
			seriesIndex: books.seriesIndex,
		})
		.from(books)
		.where(and(eq(books.deleted, false), isNull(books.seriesId)));
	return { entries, collections: owning, memberships, books: liveBooks };
}

export type EntryLink = {
	entryId: string;
	collectionId: string;
	bookId: string;
	/** False when only the entry goes: the book is a member already, was dismissed, or another entry claims it. */
	join: boolean;
	seriesIndex: number | null;
	position: number | null;
};

/**
 * The membership is written before the entry's tombstone, so an interrupted
 * link leaves a live member beside a live entry, which the next run resolves
 * as already joined. Two devices linking the same book write the same
 * (collection, book) row and converge on one member.
 */
export async function applyEntryLinks(
	links: readonly EntryLink[],
	now = serverNow(),
): Promise<void> {
	for (const link of links) {
		if (link.join) {
			await db
				.insert(collectionBooks)
				.values({
					collectionId: link.collectionId,
					bookId: link.bookId,
					seriesIndex: link.seriesIndex,
					position: link.position,
					deleted: false,
					updatedAt: now,
				})
				.onConflictDoUpdate({
					target: [collectionBooks.collectionId, collectionBooks.bookId],
					set: {
						seriesIndex: link.seriesIndex,
						position: link.position,
						deleted: false,
						updatedAt: now,
					},
				});
		}
		await db
			.update(collectionEntries)
			.set({ deleted: true, linkedBookId: link.bookId, updatedAt: now })
			.where(and(eq(collectionEntries.id, link.entryId), eq(collectionEntries.deleted, false)));
	}
}
