import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dismissServerOlderNotice, getServerOlder } from "../../sync";
import { syncKeys } from "./query-keys";

/** Whether the last pull found a sync server older than this build, and the reader dismissed the hint. */
export function useServerOlder() {
	return useQuery({ queryKey: syncKeys.serverOlder, queryFn: getServerOlder });
}

export function useDismissServerOlderNotice() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: dismissServerOlderNotice,
		onSuccess: () => queryClient.invalidateQueries({ queryKey: syncKeys.serverOlder }),
	});
}
