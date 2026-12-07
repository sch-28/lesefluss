import type { ReceivedCollectionShare } from "@lesefluss/core";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { GetAccessSheet } from "../../components/connectors/copy-access";
import { toast } from "../../components/toast";
import { fingerprintStorageBook } from "../../services/connectors/storage-fingerprint";
import { bookKeys } from "../../services/db/hooks/query-keys";
import { connectorHooks } from "../../services/db/hooks/use-connectors";
import type { CollectionEntry } from "../../services/db/schema";
import { useHeldShareSnapshot } from "../../services/social/collection-shares";
import {
	addSharedEntryFromStorage,
	SharedEntryAddError,
	type SharedEntryPlace,
	sharedEntryPlaceOf,
	storagePlacesOfEntries,
} from "../../services/social/shared-list-storage";
import { scheduleSyncPush } from "../../services/sync";
import { log } from "../../utils/log";
import { importErrorMessage } from "./import-errors";

export type SharedListPlaces = {
	placeOf: (entryId: string) => SharedEntryPlace | null;
	/** The entry whose book is being added, while an add runs. */
	addingId: string | null;
	add: (entry: CollectionEntry, place: Extract<SharedEntryPlace, { kind: "add" }>) => void;
	getAccess: () => void;
	sheet: React.ReactNode;
};

/**
 * Where the sender's list says each place without a book is kept, on a copy
 * of a friend's list: Add from the connection she shared with this account,
 * else what is missing. Nothing is read for an own collection or a copy
 * without such places.
 */
export function useSharedListPlaces(
	share: ReceivedCollectionShare | null,
	entries: readonly CollectionEntry[],
): SharedListPlaces {
	const qc = useQueryClient();
	const connections = connectorHooks.useConnections().data;
	const [addingId, setAddingId] = useState<string | null>(null);
	const [isGettingAccess, setGettingAccess] = useState(false);
	const sender = share?.sender ?? null;
	const snapshot = useHeldShareSnapshot(share, !!sender && entries.length > 0);
	const places = useMemo(() => {
		if (!snapshot.data || !sender || !connections) return new Map<string, SharedEntryPlace>();
		const named = storagePlacesOfEntries(snapshot.data, entries);
		return new Map(
			[...named].map(([id, place]) => [id, sharedEntryPlaceOf(place, sender.userId, connections)]),
		);
	}, [snapshot.data, sender, connections, entries]);

	const add = (entry: CollectionEntry, place: Extract<SharedEntryPlace, { kind: "add" }>) => {
		if (!share || addingId) return;
		setAddingId(entry.id);
		addSharedEntryFromStorage({
			copyCollectionId: share.copyCollectionId,
			entry,
			connectionId: place.connectionId,
			path: place.path,
			describeError: importErrorMessage,
		})
			.then((bookId) => {
				toast.success(`Added from ${place.label}.`);
				scheduleSyncPush();
				// The list's places match this book on the server only by its file's fingerprint.
				fingerprintStorageBook(bookId).catch((err: unknown) =>
					log.warn("social", "fingerprint after add from storage failed:", err),
				);
			})
			.catch((err: unknown) => {
				log.warn("social", "add from storage failed:", err);
				toast.warning(err instanceof SharedEntryAddError ? err.message : importErrorMessage(err));
			})
			.finally(() => {
				setAddingId(null);
				void qc.invalidateQueries({ queryKey: bookKeys.all });
			});
	};

	return {
		placeOf: (entryId) => places.get(entryId) ?? null,
		addingId,
		add,
		getAccess: () => setGettingAccess(true),
		sheet: sender ? (
			<GetAccessSheet
				isOpen={isGettingAccess}
				onClose={() => setGettingAccess(false)}
				owner={sender.name}
				label={`${sender.name}'s storage`}
				onceSaved="you can add the list's books from it"
			/>
		) : null,
	};
}
