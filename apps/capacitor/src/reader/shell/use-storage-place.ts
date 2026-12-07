import { useMemo } from "react";
import type { FileAway } from "@/pages/reader/pages-unavailable";
import { placeConnectionOf } from "@/services/connectors/place-binding";
import {
	type StoragePlace,
	type StorageReach,
	storagePlaceOf,
	storageReachOf,
} from "@/services/connectors/streamed-book";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import { useCopyFileMissing } from "@/services/db/hooks/use-copy-file-missing";
import type { Book } from "@/services/db/schema";

export type StorageFileState = {
	/** Set once the pages may be read from it: a copy's only once its file is found there. */
	place: StoragePlace | null;
	/** Why it can't be, null while that is found out. */
	away: FileAway | null;
	/** Looks for a copy's file at its place again. */
	recheck: () => void;
};

type AwayKind = "unplaced" | "checking" | NonNullable<FileAway["copyPlace"]> | "not-connected";

/** A page book's place in storage on this device, for a book with no kept file. */
export function useStoragePlace(book: Book, filePath: string | null): StorageFileState {
	const connections = connectorHooks.useConnections().data;
	const reach = filePath ? "none" : storageReachOf(book, connections);
	const found = reach === "here" ? storagePlaceOf(book, connections) : null;
	const { missing, recheck } = useCopyFileMissing(book, book.isCopy ? found : null);
	const place = found && (!book.isCopy || missing === false) ? found : null;
	const kind = awayKindOf(reach, !!found && !place, missing);
	const label = connections ? (placeConnectionOf(book, connections)?.label ?? null) : null;
	const away = useMemo((): FileAway | null => {
		if (kind === "checking") return null;
		if (kind === "needs-access" || kind === "file-missing" || kind === "no-longer-shared") {
			return { notConnected: null, copyPlace: kind };
		}
		return { notConnected: kind === "not-connected" ? { label } : null };
	}, [kind, label]);
	return { place, away, recheck };
}

function awayKindOf(reach: StorageReach, isLookingUp: boolean, missing: boolean | null): AwayKind {
	if (reach === "none") return "unplaced";
	if (reach === "checking" || (isLookingUp && missing === null)) return "checking";
	if (reach === "needs-access" || reach === "no-longer-shared") return reach;
	if (reach === "file-missing" || missing) return "file-missing";
	return "not-connected";
}
