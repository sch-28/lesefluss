import type { SyncCollection, SyncCollectionBook, SyncCollectionEntry } from "@lesefluss/core";
import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { syncCollectionBooks, syncCollectionEntries, syncCollections } from "~/db/schema";

// Keeps each statement well under Postgres's 65535 bind parameters.
const CHUNK = 1000;

/**
 * Last-write-wins upsert of pushed collections, per row. Nothing is tombstoned
 * for being absent from a push. Stamps are stored as sent, like goals: every
 * push resends every row, so a clamped fast clock would win on each push.
 *
 * A client from before series collections omits `ordered` and `seriesKey`, and
 * one from before shelf views omits `view`, one from before card collections
 * omits `display` and `description`, one from before collection pictures
 * omits `coverBookId` and `coverImage`, one from before folder watches (or
 * pointed at a server without them) omits `sourceConnectorId`, `sourcePath`
 * and `watched`; its rows win by stamp but leave the stored values of those
 * fields alone.
 *
 * Returns the collections whose new picture did not fit `coverRoomBytes`.
 */
export async function upsertSyncCollections(
	exec: DbExecutor,
	userId: string,
	collections: SyncCollection[],
	coverRoomBytes = Number.POSITIVE_INFINITY,
): Promise<string[]> {
	const pushed = newestPerKey(collections, (c) => c.collectionId);
	const { admitted: newest, refused } = admitCoverImages(
		pushed,
		coverRoomBytes,
		Number.isFinite(coverRoomBytes) ? await storedCoverBytes(exec, userId, pushed) : new Map(),
	);
	const groups = groupByPresent(newest, [
		"ordered",
		"seriesKey",
		"view",
		"display",
		"description",
		"coverBookId",
		"coverImage",
		"sourceConnectorId",
		"sourcePath",
		"watched",
	]);
	for (const [present, group] of groups) {
		const optional: Record<string, SQL> = {};
		if (present.has("ordered")) optional.ordered = sql`excluded.ordered`;
		if (present.has("seriesKey")) optional.seriesKey = sql`excluded.series_key`;
		if (present.has("view")) optional.view = sql`excluded.view`;
		if (present.has("display")) optional.display = sql`excluded.display`;
		if (present.has("description")) optional.description = sql`excluded.description`;
		if (present.has("coverBookId")) optional.coverBookId = sql`excluded.cover_book_id`;
		if (present.has("sourceConnectorId") || present.has("sourcePath")) {
			optional.sourceConnectorId = sql`excluded.source_connector_id`;
			optional.sourcePath = sql`excluded.source_path`;
		}
		if (present.has("watched")) optional.watched = sql`excluded.watched`;
		// A deleted collection keeps no picture, whichever client deleted it.
		optional.coverImage = present.has("coverImage")
			? sql`CASE WHEN excluded.deleted THEN NULL ELSE excluded.cover_image END`
			: sql`CASE WHEN excluded.deleted THEN NULL ELSE sync_collections.cover_image END`;
		for (const rows of chunks(group)) await upsertCollectionRows(exec, userId, rows, optional);
	}
	return refused;
}

async function storedCoverBytes(
	exec: DbExecutor,
	userId: string,
	collections: readonly SyncCollection[],
): Promise<Map<string, number>> {
	const ids = collections.filter((c) => c.coverImage && !c.deleted).map((c) => c.collectionId);
	const stored = new Map<string, number>();
	for (const part of chunks(ids)) {
		const rows = await exec
			.select({
				collectionId: syncCollections.collectionId,
				bytes: sql<number>`octet_length(${syncCollections.coverImage})`,
			})
			.from(syncCollections)
			.where(
				and(
					eq(syncCollections.userId, userId),
					inArray(syncCollections.collectionId, part),
					isNotNull(syncCollections.coverImage),
				),
			);
		for (const row of rows) stored.set(row.collectionId, Number(row.bytes));
	}
	return stored;
}

/**
 * Custom pictures in push order while their growth over the stored picture
 * (`storedBytes`) fits `roomBytes` of the content quota, which already counts
 * the stored one. One that does not fit is left out of the push (undefined),
 * so the stored picture stays, and is named in `refused`.
 */
export function admitCoverImages(
	collections: readonly SyncCollection[],
	roomBytes: number,
	storedBytes: ReadonlyMap<string, number> = new Map(),
): { admitted: SyncCollection[]; refused: string[] } {
	let room = roomBytes;
	const refused: string[] = [];
	const admitted = collections.map((c) => {
		if (!c.coverImage || c.deleted) return c;
		const growth = c.coverImage.length - (storedBytes.get(c.collectionId) ?? 0);
		if (growth > room) {
			refused.push(c.collectionId);
			return { ...c, coverImage: undefined };
		}
		room -= Math.max(0, growth);
		return c;
	});
	return { admitted, refused };
}

/** A path means nothing without its connection: stored as a pair, or neither. */
function folderOf(c: SyncCollection) {
	const paired = !!c.sourceConnectorId && !!c.sourcePath;
	const sent = c.sourceConnectorId !== undefined || c.sourcePath !== undefined;
	return {
		sourceConnectorId: sent ? (paired ? c.sourceConnectorId : null) : undefined,
		sourcePath: sent ? (paired ? c.sourcePath : null) : undefined,
		watched: c.watched === undefined ? undefined : paired && c.watched,
	};
}

async function upsertCollectionRows(
	exec: DbExecutor,
	userId: string,
	rows: SyncCollection[],
	optional: Record<string, SQL>,
): Promise<void> {
	await exec
		.insert(syncCollections)
		.values(
			rows.map((c) => ({
				userId,
				collectionId: c.collectionId,
				name: c.name,
				sortOrder: c.sortOrder,
				ordered: c.ordered,
				seriesKey: c.seriesKey,
				view: c.view,
				display: c.display,
				description: c.description,
				coverBookId: c.coverBookId,
				coverImage: c.deleted ? null : c.coverImage,
				...folderOf(c),
				deleted: c.deleted,
				createdAt: new Date(c.createdAt),
				updatedAt: new Date(c.updatedAt),
			})),
		)
		.onConflictDoUpdate({
			target: [syncCollections.userId, syncCollections.collectionId],
			set: {
				name: sql`excluded.name`,
				sortOrder: sql`excluded.sort_order`,
				...optional,
				deleted: sql`excluded.deleted`,
				createdAt: sql`excluded.created_at`,
				updatedAt: sql`excluded.updated_at`,
			},
			setWhere: sql`excluded.updated_at > sync_collections.updated_at`,
		});
}

export async function upsertSyncCollectionBooks(
	exec: DbExecutor,
	userId: string,
	memberships: SyncCollectionBook[],
): Promise<void> {
	const unique = newestPerKey(memberships, (m) => `${m.collectionId}\u0000${m.bookId}`);
	for (const [present, group] of groupByPresent(unique, ["seriesIndex", "position"])) {
		const optional: Record<string, SQL> = {};
		if (present.has("seriesIndex")) optional.seriesIndex = sql`excluded.series_index`;
		if (present.has("position")) optional.position = sql`excluded.position`;
		for (const rows of chunks(group)) await upsertMembershipRows(exec, userId, rows, optional);
	}
}

async function upsertMembershipRows(
	exec: DbExecutor,
	userId: string,
	rows: SyncCollectionBook[],
	optional: Record<string, SQL>,
): Promise<void> {
	await exec
		.insert(syncCollectionBooks)
		.values(
			rows.map((m) => ({
				userId,
				collectionId: m.collectionId,
				bookId: m.bookId,
				seriesIndex: m.seriesIndex,
				position: m.position,
				deleted: m.deleted,
				updatedAt: new Date(m.updatedAt),
			})),
		)
		.onConflictDoUpdate({
			target: [
				syncCollectionBooks.userId,
				syncCollectionBooks.collectionId,
				syncCollectionBooks.bookId,
			],
			set: {
				...optional,
				deleted: sql`excluded.deleted`,
				updatedAt: sql`excluded.updated_at`,
			},
			setWhere: sql`excluded.updated_at > sync_collection_books.updated_at`,
		});
}

/** Every field is sent by every client that sends entries, so the whole row is replaced. */
export async function upsertSyncCollectionEntries(
	exec: DbExecutor,
	userId: string,
	entries: SyncCollectionEntry[],
): Promise<void> {
	for (const rows of chunks(newestPerKey(entries, (e) => e.entryId))) {
		await exec
			.insert(syncCollectionEntries)
			.values(
				rows.map((e) => ({
					userId,
					entryId: e.entryId,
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
					createdAt: new Date(e.createdAt),
					updatedAt: new Date(e.updatedAt),
				})),
			)
			.onConflictDoUpdate({
				target: [syncCollectionEntries.userId, syncCollectionEntries.entryId],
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
				setWhere: sql`excluded.updated_at > sync_collection_entries.updated_at`,
			});
	}
}

/** One statement may not upsert the same key twice, so duplicates in a push collapse to the newest. */
function newestPerKey<T extends { updatedAt: number }>(rows: T[], key: (row: T) => string): T[] {
	const byKey = new Map<string, T>();
	for (const row of rows) {
		const k = key(row);
		const seen = byKey.get(k);
		if (!seen || row.updatedAt > seen.updatedAt) byKey.set(k, row);
	}
	return [...byKey.values()];
}

/** Splits rows by which of the optional fields they carry, so each group gets the `set` clause that leaves absent fields stored. */
function groupByPresent<T extends object, K extends keyof T & string>(
	rows: T[],
	fields: K[],
): Map<Set<K>, T[]> {
	const bySignature = new Map<string, { present: Set<K>; rows: T[] }>();
	for (const row of rows) {
		const present = fields.filter((f) => row[f] !== undefined);
		const signature = present.join(",");
		const group = bySignature.get(signature) ?? { present: new Set(present), rows: [] };
		group.rows.push(row);
		bySignature.set(signature, group);
	}
	return new Map([...bySignature.values()].map((g) => [g.present, g.rows]));
}

function* chunks<T>(rows: T[]): Generator<T[]> {
	for (let i = 0; i < rows.length; i += CHUNK) yield rows.slice(i, i + CHUNK);
}
