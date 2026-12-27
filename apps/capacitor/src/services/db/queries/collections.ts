import {
	COLLECTION_DESCRIPTION_MAX,
	COLLECTION_NAME_MAX,
	type CollectionDisplay,
	isCollectionCoverImage,
	normalizeSeriesKey,
	SERIES_ID_PREFIX,
	seriesCollectionId,
} from "@lesefluss/core";
import { and, asc, eq, inArray, isNotNull, isNull, like, ne, sql } from "drizzle-orm";
import { randomHexId } from "../../../utils/random-id";
import { memberNumber } from "../../member-number";
import { serverNow } from "../../sync/server-clock";
import { db } from "../index";
import {
	books,
	type Collection,
	type CollectionBook,
	collectionBooks,
	collectionEntries,
	collections,
} from "../schema";
import { applyEntryLinks, tombstoneEntriesOfCollection } from "./collection-entries";

// 16 bound columns per collection row stays under SQLite's 999 parameters.
const CHUNK_SIZE = 62;
// Below this gap a midpoint stops being distinct from its neighbours.
const MIN_SORT_GAP = 1e-9;

export type CollectionWithCount = Collection & { bookCount: number };

/**
 * Membership rows of a deleted book are never written: a book tombstoned here
 * or hard-deleted after another device's delete drops out through this join.
 */
const liveMember = and(
	eq(collectionBooks.deleted, false),
	sql`EXISTS (SELECT 1 FROM ${books} WHERE ${books.id} = ${collectionBooks.bookId} AND ${books.deleted} = 0)`,
);

export function normalizeCollectionName(name: string): string {
	return name.trim().slice(0, COLLECTION_NAME_MAX);
}

export async function getCollections(): Promise<CollectionWithCount[]> {
	const bookCount =
		sql<number>`(SELECT count(*) FROM ${collectionBooks} WHERE ${collectionBooks.collectionId} = ${collections.id} AND ${liveMember})`.as(
			"book_count",
		);
	const rows = await db
		.select({
			id: collections.id,
			name: collections.name,
			sortOrder: collections.sortOrder,
			ordered: collections.ordered,
			seriesKey: collections.seriesKey,
			view: collections.view,
			display: collections.display,
			description: collections.description,
			coverBookId: collections.coverBookId,
			coverImage: collections.coverImage,
			sourceConnectorId: collections.sourceConnectorId,
			sourcePath: collections.sourcePath,
			watched: collections.watched,
			deleted: collections.deleted,
			createdAt: collections.createdAt,
			updatedAt: collections.updatedAt,
			bookCount,
		})
		.from(collections)
		.where(eq(collections.deleted, false))
		.orderBy(asc(collections.sortOrder), asc(collections.createdAt), asc(collections.id));
	return rows.map((r) => ({ ...r, bookCount: Number(r.bookCount) }));
}

export async function createCollection(name: string, now = serverNow()): Promise<Collection> {
	const trimmed = normalizeCollectionName(name);
	if (!trimmed) throw new Error("Collection name is empty");
	const [last] = await db
		.select({ sortOrder: collections.sortOrder })
		.from(collections)
		.where(eq(collections.deleted, false))
		.orderBy(sql`${collections.sortOrder} DESC`)
		.limit(1);
	const row: Collection = {
		id: randomHexId(),
		name: trimmed,
		sortOrder: (last?.sortOrder ?? 0) + 1,
		ordered: false,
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
	await db.insert(collections).values(row);
	return row;
}

/**
 * The series collection `name` derives, as a real series: later imports whose
 * file names the same series join it. A live one is returned as it is; one the
 * reader deleted comes back, since naming it again is their explicit choice.
 */
export async function createSeriesCollection(name: string, now = serverNow()): Promise<Collection> {
	const trimmed = normalizeCollectionName(name);
	const key = normalizeSeriesKey(trimmed);
	if (!key) throw new Error("Series name is empty");
	const id = seriesCollectionId(key);
	const [existing] = await db.select().from(collections).where(eq(collections.id, id));
	if (existing && !existing.deleted) return existing;
	const [last] = await db
		.select({ sortOrder: collections.sortOrder })
		.from(collections)
		.where(eq(collections.deleted, false))
		.orderBy(sql`${collections.sortOrder} DESC`)
		.limit(1);
	const row: Collection = {
		id,
		name: trimmed,
		sortOrder: (last?.sortOrder ?? 0) + 1,
		ordered: true,
		seriesKey: key,
		view: existing?.view ?? null,
		display: existing?.display ?? null,
		description: existing?.description ?? null,
		coverBookId: existing?.coverBookId ?? null,
		coverImage: existing?.coverImage ?? null,
		sourceConnectorId: existing?.sourceConnectorId ?? null,
		sourcePath: existing?.sourcePath ?? null,
		watched: existing?.watched ?? false,
		deleted: false,
		createdAt: existing?.createdAt ?? now,
		updatedAt: now,
	};
	await db
		.insert(collections)
		.values(row)
		.onConflictDoUpdate({
			target: collections.id,
			set: {
				name: row.name,
				sortOrder: row.sortOrder,
				ordered: true,
				seriesKey: key,
				deleted: false,
				updatedAt: now,
			},
		});
	return row;
}

export async function renameCollection(id: string, name: string, now = serverNow()): Promise<void> {
	const trimmed = normalizeCollectionName(name);
	if (!trimmed) throw new Error("Collection name is empty");
	await db.update(collections).set({ name: trimmed, updatedAt: now }).where(eq(collections.id, id));
}

export async function setCollectionView(
	id: string,
	view: string | null,
	now = serverNow(),
): Promise<void> {
	await db.update(collections).set({ view, updatedAt: now }).where(eq(collections.id, id));
}

export async function setCollectionDisplay(
	id: string,
	display: CollectionDisplay | null,
	now = serverNow(),
): Promise<void> {
	await db.update(collections).set({ display, updatedAt: now }).where(eq(collections.id, id));
}

export function isCardCollection(c: Pick<Collection, "display">): boolean {
	return c.display === "card";
}

export async function setCollectionOrdered(
	id: string,
	ordered: boolean,
	now = serverNow(),
): Promise<void> {
	await db.update(collections).set({ ordered, updatedAt: now }).where(eq(collections.id, id));
}

/** Moves a collection to `toIndex` in the visible order, writing one row (or all, once gaps run out). */
export async function moveCollection(
	id: string,
	toIndex: number,
	now = serverNow(),
): Promise<void> {
	const ordered = await getCollections();
	const others = ordered.filter((c) => c.id !== id);
	if (others.length === ordered.length) return;
	const index = Math.max(0, Math.min(toIndex, others.length));
	const before = others[index - 1]?.sortOrder;
	const after = others[index]?.sortOrder;
	const sortOrder =
		before === undefined
			? (after ?? 1) - 1
			: after === undefined
				? before + 1
				: (before + after) / 2;

	const crowded =
		(before !== undefined && sortOrder - before < MIN_SORT_GAP) ||
		(after !== undefined && after - sortOrder < MIN_SORT_GAP);
	if (!crowded) {
		await db.update(collections).set({ sortOrder, updatedAt: now }).where(eq(collections.id, id));
		return;
	}
	const moved = ordered.find((c) => c.id === id) as CollectionWithCount;
	const renumbered = [...others.slice(0, index), moved, ...others.slice(index)];
	for (const [i, c] of renumbered.entries()) {
		await db
			.update(collections)
			.set({ sortOrder: i + 1, updatedAt: now })
			.where(eq(collections.id, c.id));
	}
}

/** Tombstones the collection, its memberships and its entries. The books stay in the library. */
export async function deleteCollection(id: string, now = serverNow()): Promise<void> {
	await db
		.update(collections)
		.set({ deleted: true, coverImage: null, updatedAt: now })
		.where(eq(collections.id, id));
	await db
		.update(collectionBooks)
		.set({ deleted: true, updatedAt: now })
		.where(and(eq(collectionBooks.collectionId, id), eq(collectionBooks.deleted, false)));
	await tombstoneEntriesOfCollection(id, now);
}

/**
 * Adds books, or brings back removed ones. `seriesIndex` (book id → #N) is
 * written only for the books it names; a re-added book keeps its old number otherwise.
 * A book already a live member and given no #N is left as it is, so its
 * `updatedAt` stays the time it joined.
 */
export async function addBooksToCollection(
	collectionId: string,
	bookIds: string[],
	now = serverNow(),
	seriesIndex?: ReadonlyMap<string, number | null>,
): Promise<void> {
	const unique = [...new Set(bookIds)];
	const numbered = unique.filter((id) => seriesIndex?.has(id));
	const plain = unique.filter((id) => !seriesIndex?.has(id));
	for (let i = 0; i < plain.length; i += CHUNK_SIZE) {
		await db
			.insert(collectionBooks)
			.values(
				plain
					.slice(i, i + CHUNK_SIZE)
					.map((bookId) => ({ collectionId, bookId, deleted: false, updatedAt: now })),
			)
			.onConflictDoUpdate({
				target: [collectionBooks.collectionId, collectionBooks.bookId],
				set: { deleted: false, updatedAt: now },
				setWhere: eq(collectionBooks.deleted, true),
			});
	}
	for (let i = 0; i < numbered.length; i += CHUNK_SIZE) {
		await db
			.insert(collectionBooks)
			.values(
				numbered.slice(i, i + CHUNK_SIZE).map((bookId) => ({
					collectionId,
					bookId,
					seriesIndex: seriesIndex?.get(bookId) ?? null,
					deleted: false,
					updatedAt: now,
				})),
			)
			.onConflictDoUpdate({
				target: [collectionBooks.collectionId, collectionBooks.bookId],
				set: { seriesIndex: sql`excluded.series_index`, deleted: false, updatedAt: now },
			});
	}
}

export interface MembershipOrder {
	bookId: string;
	seriesIndex: number | null;
	position: number | null;
}

/** Writes #N and manual positions of a collection's members. */
export async function setMembershipOrder(
	collectionId: string,
	order: MembershipOrder[],
	now = serverNow(),
): Promise<void> {
	for (const { bookId, seriesIndex, position } of order) {
		await db
			.update(collectionBooks)
			.set({ seriesIndex, position, updatedAt: now })
			.where(
				and(eq(collectionBooks.collectionId, collectionId), eq(collectionBooks.bookId, bookId)),
			);
	}
}

/** Live members in reading order: #N, then manual position, then title; unset values last. */
export async function getCollectionMembers(collectionId: string): Promise<CollectionBook[]> {
	return db
		.select({
			collectionId: collectionBooks.collectionId,
			bookId: collectionBooks.bookId,
			seriesIndex: collectionBooks.seriesIndex,
			position: collectionBooks.position,
			deleted: collectionBooks.deleted,
			updatedAt: collectionBooks.updatedAt,
		})
		.from(collectionBooks)
		.innerJoin(books, eq(books.id, collectionBooks.bookId))
		.where(and(eq(collectionBooks.collectionId, collectionId), liveMember))
		.orderBy(
			sql`${collectionBooks.seriesIndex} IS NULL`,
			asc(collectionBooks.seriesIndex),
			sql`${collectionBooks.position} IS NULL`,
			asc(collectionBooks.position),
			asc(books.title),
			asc(books.id),
		);
}

export async function removeBooksFromCollection(
	collectionId: string,
	bookIds: string[],
	now = serverNow(),
): Promise<void> {
	await tombstoneMemberships(collectionId, bookIds, now);
	await deleteEmptiedSeries([collectionId], now);
}

async function tombstoneMemberships(
	collectionId: string,
	bookIds: readonly string[],
	now: number,
): Promise<void> {
	for (let i = 0; i < bookIds.length; i += CHUNK_SIZE) {
		await db
			.update(collectionBooks)
			.set({ deleted: true, updatedAt: now })
			.where(
				and(
					eq(collectionBooks.collectionId, collectionId),
					eq(collectionBooks.deleted, false),
					inArray(collectionBooks.bookId, bookIds.slice(i, i + CHUNK_SIZE)),
				),
			);
	}
}

/**
 * Tombstones each of these series collections that no live book or entry is left in.
 * The tombstone drops `seriesKey`, which tells it from the reader's Delete
 * series: the reconcile forms the series again from later imports, and the
 * members' own tombstones keep the books taken out of it out.
 */
export async function deleteEmptiedSeries(
	collectionIds: readonly string[],
	now = serverNow(),
): Promise<void> {
	const unique = [...new Set(collectionIds)];
	for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
		await db
			.update(collections)
			.set({ deleted: true, seriesKey: null, coverBookId: null, coverImage: null, updatedAt: now })
			.where(
				and(
					inArray(collections.id, unique.slice(i, i + CHUNK_SIZE)),
					eq(collections.deleted, false),
					isNotNull(collections.seriesKey),
					sql`NOT EXISTS (SELECT 1 FROM ${collectionBooks} WHERE ${collectionBooks.collectionId} = ${collections.id} AND ${liveMember})`,
					sql`NOT EXISTS (SELECT 1 FROM ${collectionEntries} WHERE ${collectionEntries.collectionId} = ${collections.id} AND ${collectionEntries.deleted} = 0)`,
				),
			);
	}
}

/** Undoes `deleteEmptiedSeries` for one series; a series the reader deleted stays deleted. */
export async function restoreEmptiedSeries(
	collectionId: string,
	seriesKey: string,
	now = serverNow(),
	cover: Partial<Pick<Collection, "coverBookId" | "coverImage">> = {},
): Promise<void> {
	await db
		.update(collections)
		.set({ deleted: false, seriesKey, ...cover, updatedAt: now })
		.where(
			and(
				eq(collections.id, collectionId),
				eq(collections.deleted, true),
				isNull(collections.seriesKey),
			),
		);
}

/** After a book's delete: the series collections it leaves without a live book go too. */
export async function deleteSeriesEmptiedByBook(bookId: string, now = serverNow()): Promise<void> {
	const rows = await db
		.select({ collectionId: collectionBooks.collectionId })
		.from(collectionBooks)
		.where(and(eq(collectionBooks.bookId, bookId), eq(collectionBooks.deleted, false)));
	await deleteEmptiedSeries(
		rows.map((r) => r.collectionId),
		now,
	);
}

/** #1..#N in the order given, starting after `from`. */
function numberInOrder(bookIds: readonly string[], from: number): Map<string, number> {
	return new Map([...new Set(bookIds)].map((id, i) => [id, from + i + 1]));
}

/** The whole part of the highest #N, so books after a #2.5 start at #3. */
async function highestSeriesIndex(collectionId: string): Promise<number> {
	const [row] = await db
		.select({ max: sql<number | null>`max(${collectionBooks.seriesIndex})`.as("max_index") })
		.from(collectionBooks)
		.where(and(eq(collectionBooks.collectionId, collectionId), liveMember));
	return Math.floor(Number(row?.max ?? 0));
}

/**
 * A new collection holding `bookIds`; an ordered one numbers them in the order
 * given. A series is always ordered and is the series `name` derives, so a live
 * one of that name takes the books after its last #N. The adapter commits each
 * statement on its own, so a failure part way leaves the collection with the
 * books written so far.
 */
export async function createCollectionWithBooks(
	name: string,
	bookIds: readonly string[],
	options: { ordered?: boolean; series?: boolean } = {},
	now = serverNow(),
): Promise<Collection> {
	if (options.series) {
		const series = await createSeriesCollection(name, now);
		if (bookIds.length > 0) await appendBooksToCollection(series.id, bookIds, now);
		return series;
	}
	const ordered = options.ordered ?? false;
	const row = await createCollection(name, now);
	if (ordered) await setCollectionOrdered(row.id, true, now);
	if (bookIds.length > 0) {
		await addBooksToCollection(
			row.id,
			[...bookIds],
			now,
			ordered ? numberInOrder(bookIds, 0) : undefined,
		);
	}
	return { ...row, ordered };
}

export type CollectionCover = { kind: "book"; bookId: string } | { kind: "image"; image: string };

export async function setCollectionCover(
	id: string,
	cover: CollectionCover | null,
	now = serverNow(),
): Promise<void> {
	if (cover?.kind === "image" && !isCollectionCoverImage(cover.image)) {
		throw new Error("Not a collection cover image");
	}
	await db
		.update(collections)
		.set({
			coverBookId: cover?.kind === "book" ? cover.bookId : null,
			coverImage: cover?.kind === "image" ? cover.image : null,
			updatedAt: now,
		})
		.where(eq(collections.id, id));
}

export type CollectionEdit = {
	name?: string;
	ordered?: boolean;
	display?: CollectionDisplay | null;
	description?: string | null;
	/** Null goes back to the default fan of member covers. */
	cover?: CollectionCover | null;
	add?: readonly string[];
	remove?: readonly string[];
};

/**
 * One save of the collection page. Turning Keep in order on numbers the
 * unnumbered members after the last #N, in the order they joined; books added
 * to an ordered collection follow them. Renaming leaves a series collection's
 * `seriesKey` alone.
 */
export async function editCollection(
	id: string,
	edit: CollectionEdit,
	now = serverNow(),
): Promise<void> {
	const wasOrdered = await isCollectionOrdered(id);
	if (edit.name !== undefined) await renameCollection(id, edit.name, now);
	if (edit.ordered !== undefined) await setCollectionOrdered(id, edit.ordered, now);
	if (edit.display !== undefined) await setCollectionDisplay(id, edit.display, now);
	if (edit.description !== undefined) {
		const description = edit.description?.trim().slice(0, COLLECTION_DESCRIPTION_MAX) || null;
		await db.update(collections).set({ description, updatedAt: now }).where(eq(collections.id, id));
	}
	if (edit.cover !== undefined) await setCollectionCover(id, edit.cover, now);
	if (edit.remove?.length) await tombstoneMemberships(id, edit.remove, now);
	if (edit.ordered && !wasOrdered) await numberUnnumberedMembers(id, now);
	if (edit.add?.length) await appendBooksToCollection(id, edit.add, now);
	// After the add: a save that swaps every book keeps the series.
	if (edit.remove?.length) await deleteEmptiedSeries([id], now);
}

async function isCollectionOrdered(id: string): Promise<boolean> {
	const [row] = await db
		.select({ ordered: collections.ordered })
		.from(collections)
		.where(eq(collections.id, id));
	return row?.ordered ?? false;
}

const byTitle = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * A manual position comes first; otherwise a member's `updatedAt` is when it
 * joined, since a plain collection writes a membership row only when a book
 * joins or leaves. A #N cleared by a series write moves it too. Books that joined
 * together go by title, 2 before 10.
 */
async function numberUnnumberedMembers(collectionId: string, now: number): Promise<void> {
	const members = await getCollectionMembers(collectionId);
	const titleRows = await db
		.select({ id: books.id, title: books.title })
		.from(books)
		.innerJoin(collectionBooks, eq(books.id, collectionBooks.bookId))
		.where(eq(collectionBooks.collectionId, collectionId));
	const titles = new Map(titleRows.map((row) => [row.id, row.title]));
	const unnumbered = members
		.filter((m) => m.seriesIndex === null)
		.sort(
			(a, b) =>
				(a.position ?? Number.POSITIVE_INFINITY) - (b.position ?? Number.POSITIVE_INFINITY) ||
				a.updatedAt - b.updatedAt ||
				byTitle.compare(titles.get(a.bookId) ?? "", titles.get(b.bookId) ?? ""),
		)
		.map((m) => m.bookId);
	if (unnumbered.length === 0) return;
	const numbers = numberInOrder(unnumbered, await highestSeriesIndex(collectionId));
	for (const [bookId, seriesIndex] of numbers) {
		await db
			.update(collectionBooks)
			.set({ seriesIndex, updatedAt: now })
			.where(
				and(eq(collectionBooks.collectionId, collectionId), eq(collectionBooks.bookId, bookId)),
			);
	}
}

/** A book sits in one series: joining one tombstones its other series memberships,
 *  so auto-join does not put it back. */
async function leaveOtherSeries(
	seriesId: string,
	bookIds: readonly string[],
	now: number,
): Promise<void> {
	const otherSeries = db
		.select({ id: collections.id })
		.from(collections)
		.where(and(isNotNull(collections.seriesKey), ne(collections.id, seriesId)));
	const left: string[] = [];
	for (let i = 0; i < bookIds.length; i += CHUNK_SIZE) {
		const inOtherSeries = and(
			eq(collectionBooks.deleted, false),
			inArray(collectionBooks.bookId, bookIds.slice(i, i + CHUNK_SIZE)),
			inArray(collectionBooks.collectionId, otherSeries),
		);
		const rows = await db
			.select({ collectionId: collectionBooks.collectionId })
			.from(collectionBooks)
			.where(inOtherSeries);
		left.push(...rows.map((r) => r.collectionId));
		await db.update(collectionBooks).set({ deleted: true, updatedAt: now }).where(inOtherSeries);
	}
	await deleteEmptiedSeries(left, now);
}

/**
 * Adds books at the end: in an ordered collection each book not yet a live
 * member gets the next #N, in the order given; a live member keeps its number.
 * Joining a series collection takes the book out of its other series.
 */
export async function appendBooksToCollection(
	collectionId: string,
	bookIds: readonly string[],
	now = serverNow(),
): Promise<void> {
	const [target] = await db
		.select({ ordered: collections.ordered, seriesKey: collections.seriesKey })
		.from(collections)
		.where(eq(collections.id, collectionId));
	const live = new Set(await getCollectionBookIds(collectionId));
	const fresh = bookIds.filter((id) => !live.has(id));
	if (!target?.ordered) {
		await addBooksToCollection(collectionId, [...bookIds], now);
	} else {
		await addBooksToCollection(
			collectionId,
			[...bookIds],
			now,
			numberInOrder(fresh, await highestSeriesIndex(collectionId)),
		);
	}
	// After the add: a failed add leaves the book in its old series, not in none.
	if (target?.seriesKey) await leaveOtherSeries(collectionId, fresh, now);
}

/** The empty place of a list an import was started from: a missing entry, or a number no book has. */
export type ImportSlot = { collectionId: string } & (
	| { kind: "entry"; entryId: string; index: number | null }
	| { kind: "number"; index: number }
);

/**
 * Puts a book on the empty place the reader imported it for. A place taken or
 * removed in the meantime makes it an ordinary add at the end.
 */
export async function fillCollectionSlot(
	slot: ImportSlot,
	bookId: string,
	now = serverNow(),
): Promise<void> {
	const { collectionId } = slot;
	if (slot.kind === "entry") {
		const [entry] = await db
			.select()
			.from(collectionEntries)
			.where(and(eq(collectionEntries.id, slot.entryId), eq(collectionEntries.deleted, false)));
		if (!entry) return appendBooksToCollection(collectionId, [bookId], now);
		const { seriesIndex, position } = entry;
		await applyEntryLinks(
			[{ entryId: entry.id, collectionId, bookId, join: true, seriesIndex, position }],
			now,
		);
	} else {
		const [taken] = await db
			.select({ bookId: collectionBooks.bookId })
			.from(collectionBooks)
			.innerJoin(books, and(eq(books.id, collectionBooks.bookId), eq(books.deleted, false)))
			.where(
				and(
					eq(collectionBooks.collectionId, collectionId),
					eq(collectionBooks.seriesIndex, slot.index),
					ne(collectionBooks.bookId, bookId),
					liveMember,
				),
			)
			.limit(1);
		if (taken) return appendBooksToCollection(collectionId, [bookId], now);
		await addBooksToCollection(collectionId, [bookId], now, new Map([[bookId, slot.index]]));
	}
	const [target] = await db
		.select({ seriesKey: collections.seriesKey })
		.from(collections)
		.where(eq(collections.id, collectionId));
	if (target?.seriesKey) await leaveOtherSeries(collectionId, [bookId], now);
}

export async function getCollectionBookIds(collectionId: string): Promise<string[]> {
	const rows = await db
		.select({ bookId: collectionBooks.bookId })
		.from(collectionBooks)
		.where(and(eq(collectionBooks.collectionId, collectionId), liveMember));
	return rows.map((r) => r.bookId);
}

/** Every live membership of a live collection, as book id → collection ids. */
export async function getCollectionMemberships(): Promise<Map<string, string[]>> {
	const rows = await db
		.select({ bookId: collectionBooks.bookId, collectionId: collectionBooks.collectionId })
		.from(collectionBooks)
		.innerJoin(collections, eq(collections.id, collectionBooks.collectionId))
		.where(and(liveMember, eq(collections.deleted, false)));
	const byBook = new Map<string, string[]>();
	for (const { bookId, collectionId } of rows) {
		const ids = byBook.get(bookId);
		if (ids) ids.push(collectionId);
		else byBook.set(bookId, [collectionId]);
	}
	return byBook;
}

export type SeriesMembership = { collectionId: string; seriesIndex: number | null };

/** A book's place in one live collection, for the library's card collections and the book page. */
export type MembershipDetail = {
	collectionId: string;
	name: string;
	ordered: boolean;
	isSeries: boolean;
	isCard: boolean;
	/** The membership's #N; a series falls back to the book's own number. */
	number: number | null;
};

export async function getMembershipDetails(): Promise<Map<string, MembershipDetail[]>> {
	const rows = await db
		.select({
			bookId: collectionBooks.bookId,
			collectionId: collectionBooks.collectionId,
			seriesIndex: collectionBooks.seriesIndex,
			// Aliased: the native driver keys a row by column name, and both tables have series_index.
			bookSeriesIndex: sql<number | null>`${books.seriesIndex}`.as("book_series_index"),
			name: collections.name,
			ordered: collections.ordered,
			seriesKey: collections.seriesKey,
			display: collections.display,
		})
		.from(collectionBooks)
		.innerJoin(collections, eq(collections.id, collectionBooks.collectionId))
		.innerJoin(books, eq(books.id, collectionBooks.bookId))
		.where(and(liveMember, eq(collections.deleted, false)))
		.orderBy(asc(collections.sortOrder), asc(collections.createdAt), asc(collections.id));
	const byBook = new Map<string, MembershipDetail[]>();
	for (const r of rows) {
		const isSeries = r.seriesKey !== null;
		const detail: MembershipDetail = {
			collectionId: r.collectionId,
			name: r.name,
			ordered: r.ordered || isSeries,
			isSeries,
			isCard: isCardCollection(r),
			number: memberNumber(r.seriesIndex, isSeries, r.bookSeriesIndex),
		};
		const list = byBook.get(r.bookId);
		if (list) list.push(detail);
		else byBook.set(r.bookId, [detail]);
	}
	return byBook;
}

/**
 * Every live membership of a live series collection (one with a series key),
 * as book id → memberships in sidebar order, which picks the book's #N badge.
 */
export async function getSeriesMemberships(): Promise<Map<string, SeriesMembership[]>> {
	const rows = await db
		.select({
			bookId: collectionBooks.bookId,
			collectionId: collectionBooks.collectionId,
			seriesIndex: collectionBooks.seriesIndex,
		})
		.from(collectionBooks)
		.innerJoin(collections, eq(collections.id, collectionBooks.collectionId))
		.where(and(liveMember, eq(collections.deleted, false), isNotNull(collections.seriesKey)))
		.orderBy(asc(collections.sortOrder), asc(collections.createdAt), asc(collections.id));
	const byBook = new Map<string, SeriesMembership[]>();
	for (const { bookId, collectionId, seriesIndex } of rows) {
		const entry = { collectionId, seriesIndex };
		const list = byBook.get(bookId);
		if (list) list.push(entry);
		else byBook.set(bookId, [entry]);
	}
	return byBook;
}

/** The book's place in its first live series, the same series the cards and detail page show. */
export async function getSeriesMembershipForBook(
	bookId: string,
): Promise<{ collectionId: string; seriesIndex: number | null } | null> {
	const [row] = await db
		.select({
			collectionId: collectionBooks.collectionId,
			seriesIndex: collectionBooks.seriesIndex,
		})
		.from(collectionBooks)
		.innerJoin(collections, eq(collections.id, collectionBooks.collectionId))
		.where(
			and(
				eq(collectionBooks.bookId, bookId),
				eq(collectionBooks.deleted, false),
				eq(collections.deleted, false),
				isNotNull(collections.seriesKey),
			),
		)
		.orderBy(asc(collections.sortOrder), asc(collections.createdAt), asc(collections.id))
		.limit(1);
	return row ?? null;
}

/** The live collections a book is in. */
export async function getCollectionIdsForBook(bookId: string): Promise<string[]> {
	const rows = await db
		.select({ collectionId: collectionBooks.collectionId })
		.from(collectionBooks)
		.innerJoin(collections, eq(collections.id, collectionBooks.collectionId))
		.where(
			and(
				eq(collectionBooks.bookId, bookId),
				eq(collectionBooks.deleted, false),
				eq(collections.deleted, false),
			),
		);
	return rows.map((r) => r.collectionId);
}

/** Every row, tombstones included: a push always resends them so deletes reach the server. */
export async function getAllCollectionsForSync(): Promise<Collection[]> {
	return db.select().from(collections);
}

export async function getAllCollectionBooksForSync(): Promise<CollectionBook[]> {
	return db.select().from(collectionBooks);
}

/** Live, non-chapter books that carry a series hint. */
export async function getSeriesHintBooks() {
	return db
		.select({
			id: books.id,
			title: books.title,
			addedAt: books.addedAt,
			seriesName: books.seriesName,
			seriesIndex: books.seriesIndex,
		})
		.from(books)
		.where(and(eq(books.deleted, false), isNull(books.seriesId), isNotNull(books.seriesName)));
}

/** Every series collection row and its memberships, tombstones included: they are the dismissals. */
export async function getSeriesReconcileRows(): Promise<{
	collections: Collection[];
	memberships: CollectionBook[];
}> {
	const seriesRows = like(collections.id, `${SERIES_ID_PREFIX}%`);
	return {
		collections: await db.select().from(collections).where(seriesRows),
		memberships: await db
			.select()
			.from(collectionBooks)
			.where(like(collectionBooks.collectionId, `${SERIES_ID_PREFIX}%`)),
	};
}

/** A series collection deleted because its last book left, as opposed to one the reader deleted. */
export function isEmptiedSeries(row: Pick<Collection, "deleted" | "seriesKey">): boolean {
	return row.deleted && row.seriesKey === null;
}

export type ImportSeriesState = {
	/** The series collection the key derives, tombstoned or not; null before it formed. */
	collection: { id: string; name: string; deleted: boolean; bookCount: number } | null;
	/** Live books with the key that were not taken out of it, oldest first. */
	others: { id: string; title: string }[];
};

/** What an import whose file names this series key would join. */
export async function getImportSeriesState(seriesKey: string): Promise<ImportSeriesState> {
	const id = seriesCollectionId(seriesKey);
	const [row] = await db.select().from(collections).where(eq(collections.id, id));
	const memberships = await db
		.select({ bookId: collectionBooks.bookId, deleted: collectionBooks.deleted })
		.from(collectionBooks)
		.where(eq(collectionBooks.collectionId, id));
	const dismissed = new Set(memberships.filter((m) => m.deleted).map((m) => m.bookId));
	const others = (await getSeriesHintBooks())
		.filter((b) => normalizeSeriesKey(b.seriesName) === seriesKey && !dismissed.has(b.id))
		.sort((a, b) => a.addedAt - b.addedAt || a.id.localeCompare(b.id))
		.map((b) => ({ id: b.id, title: b.title }));
	if (!row || isEmptiedSeries(row)) return { collection: null, others };
	const [count] = await db
		.select({ n: sql<number>`count(*)`.as("n") })
		.from(collectionBooks)
		.where(and(eq(collectionBooks.collectionId, id), liveMember));
	return {
		collection: { id, name: row.name, deleted: row.deleted, bookCount: Number(count?.n ?? 0) },
		others,
	};
}

/**
 * Keeps a book out of a collection for good: a tombstoned membership, written
 * even when the collection does not exist yet, which is what the series
 * reconcile here and on every other device reads as a dismissal.
 */
export async function dismissBookFromCollection(
	collectionId: string,
	bookId: string,
	now = serverNow(),
): Promise<void> {
	await db
		.insert(collectionBooks)
		.values({ collectionId, bookId, deleted: true, updatedAt: now })
		.onConflictDoUpdate({
			target: [collectionBooks.collectionId, collectionBooks.bookId],
			set: { deleted: true, updatedAt: now },
		});
}

/** Inserts rows that do not exist yet; an existing row (live or tombstoned) wins,
 *  except an emptied series collection, which the reconcile forms again. */
export async function insertMissingCollectionRows(
	newCollections: Collection[],
	newMemberships: CollectionBook[],
): Promise<void> {
	for (let i = 0; i < newCollections.length; i += CHUNK_SIZE) {
		await db
			.insert(collections)
			.values(newCollections.slice(i, i + CHUNK_SIZE))
			.onConflictDoUpdate({
				target: collections.id,
				set: {
					name: sql`excluded.name`,
					sortOrder: sql`excluded.sort_order`,
					ordered: sql`excluded.ordered`,
					seriesKey: sql`excluded.series_key`,
					deleted: sql`excluded.deleted`,
					updatedAt: sql`excluded.updated_at`,
				},
				setWhere: and(eq(collections.deleted, true), isNull(collections.seriesKey)),
			});
	}
	for (let i = 0; i < newMemberships.length; i += CHUNK_SIZE) {
		await db
			.insert(collectionBooks)
			.values(newMemberships.slice(i, i + CHUNK_SIZE))
			.onConflictDoNothing();
	}
}

export async function upsertCollections(rows: Collection[]): Promise<void> {
	for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
		await db
			.insert(collections)
			.values(rows.slice(i, i + CHUNK_SIZE))
			.onConflictDoUpdate({
				target: collections.id,
				set: {
					name: sql`excluded.name`,
					sortOrder: sql`excluded.sort_order`,
					ordered: sql`excluded.ordered`,
					seriesKey: sql`excluded.series_key`,
					view: sql`excluded.view`,
					display: sql`excluded.display`,
					description: sql`excluded.description`,
					coverBookId: sql`excluded.cover_book_id`,
					coverImage: sql`excluded.cover_image`,
					sourceConnectorId: sql`excluded.source_connector_id`,
					sourcePath: sql`excluded.source_path`,
					watched: sql`excluded.watched`,
					deleted: sql`excluded.deleted`,
					createdAt: sql`excluded.created_at`,
					updatedAt: sql`excluded.updated_at`,
				},
				where: sql`${collections.updatedAt} < excluded.updated_at`,
			});
	}
}

export async function upsertCollectionBooks(rows: CollectionBook[]): Promise<void> {
	for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
		await db
			.insert(collectionBooks)
			.values(rows.slice(i, i + CHUNK_SIZE))
			.onConflictDoUpdate({
				target: [collectionBooks.collectionId, collectionBooks.bookId],
				set: {
					seriesIndex: sql`excluded.series_index`,
					position: sql`excluded.position`,
					deleted: sql`excluded.deleted`,
					updatedAt: sql`excluded.updated_at`,
				},
				where: sql`${collectionBooks.updatedAt} < excluded.updated_at`,
			});
	}
}

/** A folder in the user's storage: its connection and its path inside it. */
export type CollectionFolder = { connectorId: string; path: string };

/** The live collection made from this folder, found by the folder whatever it is called now. */
export async function getCollectionByFolder(folder: CollectionFolder): Promise<Collection | null> {
	const [row] = await db
		.select()
		.from(collections)
		.where(
			and(
				eq(collections.deleted, false),
				eq(collections.sourceConnectorId, folder.connectorId),
				eq(collections.sourcePath, folder.path),
			),
		)
		.orderBy(asc(collections.createdAt), asc(collections.id))
		.limit(1);
	return row ?? null;
}

export async function setCollectionFolder(
	id: string,
	folder: CollectionFolder,
	now = serverNow(),
): Promise<void> {
	await db
		.update(collections)
		.set({ sourceConnectorId: folder.connectorId, sourcePath: folder.path, updatedAt: now })
		.where(eq(collections.id, id));
}

/** A live collection without a description: only such a one takes one from its folder's file. */
export async function collectionLacksDescription(id: string): Promise<boolean> {
	const [row] = await db
		.select({ description: collections.description })
		.from(collections)
		.where(and(eq(collections.id, id), eq(collections.deleted, false)));
	return !!row && !row.description?.trim();
}

/** Written only while the collection has none, so a description the reader typed meanwhile stays. */
export async function fillEmptyCollectionDescription(
	id: string,
	description: string,
	now = serverNow(),
): Promise<void> {
	await db
		.update(collections)
		.set({ description: description.slice(0, COLLECTION_DESCRIPTION_MAX), updatedAt: now })
		.where(
			and(
				eq(collections.id, id),
				eq(collections.deleted, false),
				sql`coalesce(trim(${collections.description}, char(32, 9, 10, 13)), '') = ''`,
			),
		);
}

export async function setCollectionWatched(
	id: string,
	watched: boolean,
	now = serverNow(),
): Promise<void> {
	await db
		.update(collections)
		.set({ watched, updatedAt: now })
		.where(and(eq(collections.id, id), isNotNull(collections.sourcePath)));
}

export async function getWatchedCollections(): Promise<Collection[]> {
	return db
		.select()
		.from(collections)
		.where(
			and(
				eq(collections.deleted, false),
				eq(collections.watched, true),
				isNotNull(collections.sourceConnectorId),
				isNotNull(collections.sourcePath),
			),
		)
		.orderBy(asc(collections.sortOrder), asc(collections.id));
}
