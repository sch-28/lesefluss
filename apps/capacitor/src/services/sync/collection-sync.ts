import {
	COLLECTION_BOOKS_PUSH_MAX,
	COLLECTION_ENTRIES_PUSH_MAX,
	COLLECTIONS_PUSH_MAX,
	type SyncCollection,
	type SyncCollectionBook,
	SyncCollectionBookSchema,
	type SyncCollectionEntry,
	SyncCollectionEntrySchema,
	SyncCollectionSchema,
} from "@lesefluss/core";
import type { Collection, CollectionBook, CollectionEntry } from "../db/schema";

/** `withFolder` only for a server that stores a collection's storage folder (FOLDER_WATCH_CAPABILITY). */
export function collectionToSync(
	c: Collection,
	{ withFolder = false }: { withFolder?: boolean } = {},
): SyncCollection {
	return {
		collectionId: c.id,
		name: c.name,
		sortOrder: c.sortOrder,
		ordered: c.ordered,
		seriesKey: c.seriesKey,
		view: c.view,
		display: c.display,
		description: c.description,
		coverBookId: c.coverBookId,
		coverImage: c.coverImage,
		...(withFolder
			? { sourceConnectorId: c.sourceConnectorId, sourcePath: c.sourcePath, watched: c.watched }
			: {}),
		deleted: c.deleted,
		createdAt: c.createdAt,
		updatedAt: c.updatedAt,
	};
}

export function collectionBookToSync(m: CollectionBook): SyncCollectionBook {
	return {
		collectionId: m.collectionId,
		bookId: m.bookId,
		seriesIndex: m.seriesIndex,
		position: m.position,
		deleted: m.deleted,
		updatedAt: m.updatedAt,
	};
}

export function collectionEntryToSync(e: CollectionEntry): SyncCollectionEntry {
	return {
		entryId: e.id,
		collectionId: e.collectionId,
		title: e.title,
		author: e.author,
		bookSeriesName: e.bookSeriesName,
		bookSeriesNumber: e.bookSeriesNumber,
		bookSeriesVolume: e.bookSeriesVolume,
		seriesIndex: e.seriesIndex,
		position: e.position,
		sourceSha256: e.sourceSha256,
		linkedBookId: e.linkedBookId,
		deleted: e.deleted,
		createdAt: e.createdAt,
		updatedAt: e.updatedAt,
	};
}

/** Newest wins per entry, as with collections. */
export function buildCollectionEntryMerge(
	local: readonly CollectionEntry[],
	server: readonly unknown[],
): { entries: CollectionEntry[]; rejected: number } {
	let rejected = 0;
	const mine = new Map(local.map((e) => [e.id, e]));
	const entries: CollectionEntry[] = [];
	for (const raw of server) {
		const parsed = SyncCollectionEntrySchema.safeParse(raw);
		if (!parsed.success) {
			rejected++;
			continue;
		}
		const e = parsed.data;
		const held = mine.get(e.entryId);
		if (held !== undefined && e.updatedAt <= held.updatedAt) continue;
		entries.push({
			id: e.entryId,
			collectionId: e.collectionId,
			title: e.title,
			author: e.author ?? null,
			bookSeriesName: e.bookSeriesName ?? null,
			bookSeriesNumber: e.bookSeriesNumber ?? null,
			bookSeriesVolume: e.bookSeriesVolume ?? null,
			seriesIndex: e.seriesIndex ?? null,
			position: e.position ?? null,
			sourceSha256: e.sourceSha256 ?? null,
			linkedBookId: e.linkedBookId ?? null,
			deleted: e.deleted,
			createdAt: e.createdAt,
			updatedAt: e.updatedAt,
		});
	}
	return { entries, rejected };
}

/** As `pushableCollections`. */
export function pushableCollectionEntries(local: readonly CollectionEntry[]) {
	const entries = local
		.map(collectionEntryToSync)
		.filter((row) => SyncCollectionEntrySchema.safeParse(row).success);
	return {
		collectionEntries: newestFirst(entries).slice(0, COLLECTION_ENTRIES_PUSH_MAX),
		rejected: local.length - entries.length,
	};
}

/**
 * Newest-wins per row, tombstones kept: the server rows that beat the local
 * copy, ready to upsert. Pure so the merge rules can be tested without a database.
 * A field the server omits (a server older than series collections, shelf
 * views, card collections, collection pictures or folder watches) keeps the
 * local value.
 */
export function buildCollectionMerge(
	local: { collections: Collection[]; collectionBooks: CollectionBook[] },
	server: { collections: unknown[]; collectionBooks: unknown[] },
): { collections: Collection[]; collectionBooks: CollectionBook[]; rejected: number } {
	let rejected = 0;
	const localCollections = new Map(local.collections.map((c) => [c.id, c]));
	const collections: Collection[] = [];
	for (const raw of server.collections) {
		const parsed = SyncCollectionSchema.safeParse(raw);
		if (!parsed.success) {
			rejected++;
			continue;
		}
		const c = parsed.data;
		const mine = localCollections.get(c.collectionId);
		if (mine !== undefined && c.updatedAt <= mine.updatedAt) continue;
		collections.push({
			id: c.collectionId,
			name: c.name,
			sortOrder: c.sortOrder,
			ordered: c.ordered ?? mine?.ordered ?? false,
			seriesKey: c.seriesKey !== undefined ? c.seriesKey : (mine?.seriesKey ?? null),
			view: c.view !== undefined ? c.view : (mine?.view ?? null),
			display: c.display !== undefined ? c.display : (mine?.display ?? null),
			description: c.description !== undefined ? c.description : (mine?.description ?? null),
			coverBookId: c.coverBookId !== undefined ? c.coverBookId : (mine?.coverBookId ?? null),
			coverImage: c.coverImage !== undefined ? c.coverImage : (mine?.coverImage ?? null),
			...folderOf(c, mine),
			deleted: c.deleted,
			createdAt: c.createdAt,
			updatedAt: c.updatedAt,
		});
	}

	const localMembers = new Map(
		local.collectionBooks.map((m) => [memberKey(m.collectionId, m.bookId), m]),
	);
	const collectionBooks: CollectionBook[] = [];
	for (const raw of server.collectionBooks) {
		const parsed = SyncCollectionBookSchema.safeParse(raw);
		if (!parsed.success) {
			rejected++;
			continue;
		}
		const m = parsed.data;
		const mine = localMembers.get(memberKey(m.collectionId, m.bookId));
		if (mine !== undefined && m.updatedAt <= mine.updatedAt) continue;
		collectionBooks.push({
			collectionId: m.collectionId,
			bookId: m.bookId,
			seriesIndex: m.seriesIndex !== undefined ? m.seriesIndex : (mine?.seriesIndex ?? null),
			position: m.position !== undefined ? m.position : (mine?.position ?? null),
			deleted: m.deleted,
			updatedAt: m.updatedAt,
		});
	}
	return { collections, collectionBooks, rejected };
}

/** A path means nothing without its connection: kept as a pair, or neither. */
function folderOf(
	c: SyncCollection,
	mine: Collection | undefined,
): Pick<Collection, "sourceConnectorId" | "sourcePath" | "watched"> {
	if (c.sourceConnectorId === undefined && c.sourcePath === undefined && c.watched === undefined) {
		return {
			sourceConnectorId: mine?.sourceConnectorId ?? null,
			sourcePath: mine?.sourcePath ?? null,
			watched: mine?.watched ?? false,
		};
	}
	const isPaired = !!c.sourceConnectorId && !!c.sourcePath;
	return {
		sourceConnectorId: isPaired ? (c.sourceConnectorId ?? null) : null,
		sourcePath: isPaired ? (c.sourcePath ?? null) : null,
		watched: isPaired && !!c.watched,
	};
}

/** Same reasoning as `pushableGoals`: one bad row would 400 the whole push. */
export function pushableCollections(
	local: {
		collections: Collection[];
		collectionBooks: CollectionBook[];
	},
	{ withFolders = false }: { withFolders?: boolean } = {},
) {
	const collections = local.collections
		.map((c) => collectionToSync(c, { withFolder: withFolders }))
		.filter((row) => SyncCollectionSchema.safeParse(row).success);
	const collectionBooks = local.collectionBooks
		.map(collectionBookToSync)
		.filter((row) => SyncCollectionBookSchema.safeParse(row).success);
	const rejected =
		local.collections.length +
		local.collectionBooks.length -
		collections.length -
		collectionBooks.length;
	// Over the server's cap the whole push would 400, books included. The newest
	// rows go first; an older row past the cap that never reached the server is
	// not sent (needs a push watermark to fix).
	return {
		collections: newestFirst(collections).slice(0, COLLECTIONS_PUSH_MAX),
		collectionBooks: newestFirst(collectionBooks).slice(0, COLLECTION_BOOKS_PUSH_MAX),
		rejected,
	};
}

function newestFirst<T extends { updatedAt: number }>(rows: T[]): T[] {
	return rows.length > 1 ? [...rows].sort((a, b) => b.updatedAt - a.updatedAt) : rows;
}

function memberKey(collectionId: string, bookId: string): string {
	return `${collectionId}\u0000${bookId}`;
}
