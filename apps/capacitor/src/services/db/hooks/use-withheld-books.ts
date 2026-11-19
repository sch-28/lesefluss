import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dismissWithheldNotice, getWithheldBooks } from "../../sync";
import { syncKeys } from "./query-keys";

/** The books the server withholds from this build, and the count the reader dismissed the hint at. */
export function useWithheldBooks(enabled = true) {
	return useQuery({ queryKey: syncKeys.withheldBooks, queryFn: getWithheldBooks, enabled });
}

export function useDismissWithheldNotice() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: dismissWithheldNotice,
		onSuccess: () => queryClient.invalidateQueries({ queryKey: syncKeys.withheldBooks }),
	});
}
