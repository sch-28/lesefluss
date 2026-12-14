import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getCloudStorage } from "../../sync";
import { removeAllTextOriginals } from "../../sync/original-upload";
import { getSyncedFiles, stopSyncingFile } from "../../sync/synced-files";
import { syncKeys } from "./query-keys";

/** Cloud storage use and the books refused for lack of it; see `getCloudStorage`. */
export function useCloudStorage(enabled = true) {
	return useQuery({ queryKey: syncKeys.cloudStorage, queryFn: getCloudStorage, enabled });
}

/** A server without synced files, or one offline, leaves this in error; the list is then hidden. */
export function useSyncedFiles(enabled = true) {
	return useQuery({
		queryKey: syncKeys.syncedFiles,
		queryFn: getSyncedFiles,
		enabled,
		retry: false,
	});
}

export function useStopSyncingFile() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: stopSyncingFile,
		onSettled: () => qc.invalidateQueries({ queryKey: syncKeys.syncedFiles }),
	});
}

export function useRemoveTextOriginals() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: removeAllTextOriginals,
		onSettled: () => qc.invalidateQueries({ queryKey: syncKeys.syncedFiles }),
	});
}
