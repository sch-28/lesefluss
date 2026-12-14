import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { syncKeys } from "@/services/db/hooks/query-keys";
import { useCloudStorage, useSyncedFiles } from "@/services/db/hooks/use-cloud-storage";
import type { Book } from "@/services/db/schema";
import { useIsOnline } from "@/services/social/cache";
import {
	canSyncFile,
	dropStoredView,
	getUploadView,
	loadOriginalUploads,
	originalFileBytes,
	subscribeUploads,
} from "@/services/sync/original-upload";
import { fileSyncState } from "./file-sync-state";

export function useUploadView(bookId: string) {
	useEffect(() => {
		void loadOriginalUploads();
	}, []);
	const view = useCallback(() => getUploadView(bookId), [bookId]);
	return useSyncExternalStore(subscribeUploads, view, view);
}

/** A book's own file against the account's synced copies. `asksServer` off reads nothing from the server. */
export function useFileSyncState(book: Book, isLoggedIn: boolean, asksServer: boolean) {
	const view = useUploadView(book.id);
	const isOnline = useIsOnline();
	const { data: cloud } = useCloudStorage(asksServer);
	const syncedFiles = useSyncedFiles(asksServer);
	const listed = syncedFiles.data;
	const hasFileHere = canSyncFile(book);
	const filePath = book.filePath ?? "";
	const { data: fileBytes, isError: fileUnreadable } = useQuery({
		queryKey: syncKeys.originalBytes(filePath),
		queryFn: () => originalFileBytes(filePath),
		enabled: asksServer && hasFileHere,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	const files = listed ?? cloud?.syncedFiles ?? null;
	const entry = files?.files.find((file) => file.sha256 === book.sourceSha256);
	// markStored put the file into the held list, so any list from here on is the truth.
	const listedAfterStore = view?.phase === "stored" && !!listed;
	useEffect(() => {
		if (listedAfterStore) dropStoredView(book.id);
	}, [listedAfterStore, book.id]);
	const held = listed ?? cloud?.quota ?? null;
	// Originals sent unasked give way to anything the user moves here.
	const yielding = (listed ? listed.textOriginalBytes : cloud?.quota?.yieldingBytes) ?? 0;
	const space = held
		? { usedBytes: Math.max(0, held.usedBytes - yielding), quotaBytes: held.quotaBytes }
		: null;
	const state = fileSyncState({
		isLoggedIn,
		isOnline,
		bytes: !hasFileHere ? null : fileUnreadable ? "unreadable" : (fileBytes ?? null),
		view,
		syncedBytes: files ? (entry?.bytes ?? false) : null,
		listFailed: syncedFiles.isError || (!isOnline && !listed),
		space,
	});
	return {
		state,
		isOnline,
		hasFileHere,
		isListed: files !== null,
		isStored: !!entry,
		storedBytes: entry?.bytes ?? null,
		space,
		syncedFiles,
	};
}
