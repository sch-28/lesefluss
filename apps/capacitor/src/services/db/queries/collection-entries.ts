import {
	COLLECTION_ENTRIES_PUSH_MAX,
	COLLECTION_ENTRY_TITLE_MAX,
	COLLECTION_NAME_MAX,
	SERIES_ID_PREFIX,
} from "@lesefluss/core";
import { and, asc, eq, inArray, isNull, like, sql } from "drizzle-orm";
import { randomHexId, randomSessionId } from "../../../utils/random-id";
import { serverNow } from "../../sync/server-clock";
import { db, writeTransaction } from "../index";
import {
	books,
	type Collection,
	type CollectionBook,
	type CollectionEntry,
	collectionBooks,
	collectionEntries,
	collections,
} from "../schema";

// 14 bound columns per row, or one id per IN list entry, stays under SQLite's 999 parameters.
const CHUNK_SIZE = 50;

export type NewCollectionEntry = {
	title: string;
	author?: string | null;
	bookSeriesName?: string | null;
	bookSeriesNumber?: number | null;
	bookSeriesVolume?: string | null;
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
		bookSeriesVolume: entry.bookSeriesVolume ?? null,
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

/**
 * A new ordered collection holding `entries` as its places #1, #2, ... in one
 * transaction: a failure leaves neither the collection nor any entry behind.
 */
export async function createOrderedCollectionWithEntries(
	name: string,
	entries: readonly NewCollectionEntry[],
	now = serverNow(),
): Promise<Collection> {
	const trimmed = name.trim().slice(0, COLLECTION_NAME_MAX);
	if (!trimmed) throw new Error("Collection name is empty");
	return writeTransaction(async (tx) => {
		// A push carries the newest COLLECTION_ENTRIES_PUSH_MAX entry rows, tombstones
		// included; rows past it would never reach another device.
		const [stored] = await tx
			.select({ count: sql<number>`count(*)`.as("count") })
			.from(collectionEntries);
		if ((stored?.count ?? 0) + entries.length > COLLECTION_ENTRIES_PUSH_MAX)
			throw new Error("COLLECTION_ENTRIES_FULL");
		const [last] = await tx
			.select({ sortOrder: collections.sortOrder })
			.from(collections)
			.where(eq(collections.deleted, false))
			.orderBy(sql`${collections.sortOrder} DESC`)
			.limit(1);
		const collection: Collection = {
			id: randomHexId(),
			name: trimmed,
			sortOrder: (last?.sortOrder ?? 0) + 1,
			ordered: true,
			seriesKey: null,
			view: null,
			display: null,
			description: null,
			coverBookId: null,
			coverImage: null,
			sourceConnectorId: null,
			sourcePath: null,
			watched: false,
			deleted: false,
			createdAt: now,
			updatedAt: now,
		};
		await tx.insert(collections).values(collection);
		const rows = entries.map((entry, i): CollectionEntry => {
			const title = entry.title.trim().slice(0, COLLECTION_ENTRY_TITLE_MAX);
			if (!title) throw new Error("Entry title is empty");
			return {
				id: randomSessionId(),
				collectionId: collection.id,
				title,
				author: entry.author ?? null,
				bookSeriesName: entry.bookSeriesName ?? null,
				bookSeriesNumber: entry.bookSeriesNumber ?? null,
				bookSeriesVolume: entry.bookSeriesVolume ?? null,
				seriesIndex: i + 1,
				position: null,
				sourceSha256: entry.sourceSha256 ?? null,
				linkedBookId: null,
				deleted: false,
				createdAt: now,
				updatedAt: now,
			};
		});
		for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
			await tx.insert(collectionEntries).values(rows.slice(i, i + CHUNK_SIZE));
		}
		return collection;
	});
}

export async function removeCollectionEntry(id: string, now = serverNow()): Promise<void> {
	await db
		.update(collectionEntries)
		.set({ deleted: true, updatedAt: now })
		.where(and(eq(collectionEntries.id, id), eq(collectionEntries.deleted, false)));
}

/** Undoes `removeCollectionEntry`; the entry kept its #N and position. */
export async function restoreCollectionEntry(id: string, now = serverNow()): Promise<void> {
	await db
		.update(collectionEntries)
		.set({ deleted: false, updatedAt: now })
		.where(eq(collectionEntries.id, id));
}

/**
 * A deleted book leaves its places in the lists it was linked into as missing
 * entries again, one per list, where the book last stood. A book the reader had
 * taken out of a list leaves nothing there. Runs before an emptied series is
 * dropped, which a live entry prevents.
 */
export async function reviveEntriesOfBook(bookId: string, now = serverNow()): Promise<void> {
	const rows = await db
		.select({
			id: collectionEntries.id,
			collectionId: collectionEntries.collectionId,
			entryIndex: sql<number | null>`${collectionEntries.seriesIndex}`.as("entry_index"),
			entrySha: sql<string | null>`${collectionEntries.sourceSha256}`.as("entry_sha"),
			seriesIndex: collectionBooks.seriesIndex,
			position: collectionBooks.position,
			bookSha: sql<string | null>`${books.sourceSha256}`.as("book_sha"),
		})
		.from(collectionEntries)
		.innerJoin(
			collectionBooks,
			and(
				eq(collectionBooks.collectionId, collectionEntries.collectionId),
				eq(collectionBooks.bookId, collectionEntries.linkedBookId),
			),
		)
		.innerJoin(collections, eq(collections.id, collectionEntries.collectionId))
		.innerJoin(books, eq(books.id, collectionEntries.linkedBookId))
		.where(
			and(
				eq(collectionEntries.linkedBookId, bookId),
				eq(collectionEntries.deleted, true),
				eq(collectionBooks.deleted, false),
				eq(collections.deleted, false),
			),
		)
		.orderBy(asc(collectionEntries.createdAt), asc(collectionEntries.id));
	const byCollection = new Map<string, (typeof rows)[number]>();
	for (const row of rows) {
		const picked = byCollection.get(row.collectionId);
		const holdsPlace = row.entryIndex === row.seriesIndex;
		if (!picked || (holdsPlace && picked.entryIndex !== picked.seriesIndex))
			byCollection.set(row.collectionId, row);
	}
	for (const row of byCollection.values()) {
		await db
			.update(collectionEntries)
			.set({
				deleted: false,
				linkedBookId: null,
				seriesIndex: row.seriesIndex,
				position: row.position,
				sourceSha256: row.entrySha ?? row.bookSha,
				updatedAt: now,
			})
			.where(eq(collectionEntries.id, row.id));
	}
}

/** After a merge the kept copy holds the places the dropped one had taken. */
export async function handOverEntryLinks(
	fromBookId: string,
	toBookId: string,
	now = serverNow(),
): Promise<void> {
	await db
		.update(collectionEntries)
		.set({ linkedBookId: toBookId, updatedAt: now })
		.where(eq(collectionEntries.linkedBookId, fromBookId));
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
					bookSeriesVolume: sql`excluded.book_series_volume`,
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
	seriesVolume: string | null;
};

/** A book's row in a series collection, as Edit's series field or a formed file series wrote it. */
export type SeriesPlace = {
	bookId: string;
	collectionId: string;
	/** Null once the series is gone (deleted, or emptied by its last book). */
	seriesKey: string | null;
	seriesIndex: number | null;
	/** The book was taken out of this series. */
	deleted: boolean;
};

/** Books that took a list entry's place and are still in that list. */
export async function getListPlaceBookIds(): Promise<Set<string>> {
	const rows = await db
		.selectDistinct({ bookId: collectionBooks.bookId })
		.from(collectionEntries)
		.innerJoin(
			collectionBooks,
			and(
				eq(collectionBooks.collectionId, collectionEntries.collectionId),
				eq(collectionBooks.bookId, collectionEntries.linkedBookId),
			),
		)
		.innerJoin(collections, eq(collections.id, collectionEntries.collectionId))
		.where(and(eq(collectionBooks.deleted, false), eq(collections.deleted, false)));
	return new Set(rows.map((r) => r.bookId));
}

/** What `planEntryLinks` reads: live entries, their collections and memberships (tombstones too), the live books that are not chapters and every series place. */
export async function getEntryLinkRows(): Promise<{
	entries: CollectionEntry[];
	collections: Collection[];
	memberships: CollectionBook[];
	books: EntryLinkBook[];
	seriesPlaces: SeriesPlace[];
}> {
	const entries = await db
		.select()
		.from(collectionEntries)
		.where(eq(collectionEntries.deleted, false))
		// A book goes to the first entry that asks for it, so every device must walk them alike.
		.orderBy(
			asc(collectionEntries.collectionId),
			asc(collectionEntries.seriesIndex),
			asc(collectionEntries.position),
			asc(collectionEntries.createdAt),
			asc(collectionEntries.id),
		);
	if (entries.length === 0)
		return { entries, collections: [], memberships: [], books: [], seriesPlaces: [] };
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
			seriesVolume: books.seriesVolume,
		})
		.from(books)
		.where(and(eq(books.deleted, false), isNull(books.seriesId)));
	const seriesPlaces = await db
		.select({
			bookId: collectionBooks.bookId,
			collectionId: collectionBooks.collectionId,
			seriesKey: collections.seriesKey,
			collectionDeleted: collections.deleted,
			seriesIndex: collectionBooks.seriesIndex,
			deleted: collectionBooks.deleted,
		})
		.from(collectionBooks)
		.innerJoin(collections, eq(collections.id, collectionBooks.collectionId))
		.where(like(collectionBooks.collectionId, `${SERIES_ID_PREFIX}%`));
	return {
		entries,
		collections: owning,
		memberships,
		books: liveBooks,
		seriesPlaces: seriesPlaces.map(({ collectionDeleted, ...place }) => ({
			...place,
			seriesKey: collectionDeleted ? null : place.seriesKey,
		})),
	};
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
