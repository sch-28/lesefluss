import {
	COLLECTION_ENTRY_TITLE_MAX,
	type CollectionShareSnapshot,
	type ConnectorKind,
	isSafeStoragePath,
	type SharedStoragePlace,
} from "@lesefluss/core";
import { placeConnectionOf } from "../connectors/place-binding";
import { importRemoteFiles, storageSourceFor } from "../connectors/storage-import";
import { sourceError } from "../connectors/storage-source";
import { applyEntryLinks } from "../db/queries/collection-entries";
import { getSharedCopyGaps } from "../db/queries/shared-collection-copy";
import type { CollectionEntry } from "../db/schema";

type CopyEntry = Pick<CollectionEntry, "id" | "title" | "position">;

/**
 * The storage place the sender's list names for each of the copy's places
 * without a book, by entry id. A place is the entry at the list's position
 * with the list's title there, as linking matches it, so a copy behind the
 * sender's newer list names nothing that moved.
 */
export function storagePlacesOfEntries(
	snapshot: Pick<CollectionShareSnapshot, "entries">,
	entries: readonly CopyEntry[],
): Map<string, SharedStoragePlace> {
	const places = new Map<string, SharedStoragePlace>();
	for (const entry of entries) {
		const sent = entry.position === null ? undefined : snapshot.entries[entry.position];
		if (!sent?.storage) continue;
		if (sent.title.trim().slice(0, COLLECTION_ENTRY_TITLE_MAX) !== entry.title) continue;
		places.set(entry.id, sent.storage);
	}
	return places;
}

type BindableConnection = {
	id: string;
	label: string;
	kind: ConnectorKind;
	connectedHere: boolean;
	sharedBy?: string | null;
	sharedByConnectorId?: string | null;
};

/**
 * What a place without a book can do with the storage place its list names:
 * add the book from the connection the sender gave this account, or say why
 * not. The sender's connection id alone never opens storage: it binds only
 * to a row that sender shared, as a storage copy does.
 */
export type SharedEntryPlace =
	| { kind: "add"; connectionId: string; label: string; path: string }
	| { kind: "not-here"; label: string }
	| { kind: "file-missing"; label: string }
	| { kind: "needs-access" };

export function sharedEntryPlaceOf(
	place: SharedStoragePlace,
	senderId: string,
	connections: readonly BindableConnection[],
): SharedEntryPlace {
	const row = placeConnectionOf(
		{
			isCopy: true,
			copyOwnerId: senderId,
			copyConnectorId: place.connectorId,
			sourceConnectorId: null,
		},
		connections,
	);
	if (!row) return { kind: "needs-access" };
	if (!isSafeStoragePath(place.path, row.kind)) return { kind: "file-missing", label: row.label };
	if (!row.connectedHere) return { kind: "not-here", label: row.label };
	return { kind: "add", connectionId: row.id, label: row.label, path: place.path };
}

/**
 * Imports the place's file from the bound connection as her own streamed book
 * and puts it in the copy at the entry's place. The file's name tells the
 * import a bucket file's format; a catalog's file is told by its contents.
 */
export async function addSharedEntryFromStorage({
	copyCollectionId,
	entry,
	connectionId,
	path,
	describeError,
}: {
	copyCollectionId: string;
	entry: Pick<CollectionEntry, "id" | "title" | "seriesIndex" | "position">;
	connectionId: string;
	path: string;
	describeError: (err: unknown) => string;
}): Promise<string> {
	const source = await storageSourceFor(connectionId);
	const name = source.kind === "s3" ? (path.split("/").pop() ?? path) : entry.title;
	const file = source.fileAt(path, name);
	if (!file) throw sourceError("SOURCE_NOT_FOUND");
	const result = await importRemoteFiles({ source, files: [file], mode: "stream", describeError });
	const failure = result.failures[0];
	if (failure) throw new SharedEntryAddError(failure.reason);
	const bookId = result.bookIds[0];
	if (!bookId) throw new SharedEntryAddError(describeError(sourceError("SOURCE_NOT_FOUND")));
	const { memberIds } = await getSharedCopyGaps(copyCollectionId);
	// A book already elsewhere in the list leaves this place a gap, as linking does.
	if (memberIds.includes(bookId)) return bookId;
	await applyEntryLinks([
		{
			entryId: entry.id,
			collectionId: copyCollectionId,
			bookId,
			join: true,
			seriesIndex: entry.seriesIndex,
			position: entry.position,
		},
	]);
	return bookId;
}

/** A failed add, its message already fit to show. */
export class SharedEntryAddError extends Error {}
