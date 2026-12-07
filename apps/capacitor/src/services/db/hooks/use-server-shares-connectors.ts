import { useQuery } from "@tanstack/react-query";
import { getServerSharesConnectors } from "../../sync/server-shares";
import { syncKeys } from "./query-keys";

export function useServerSharesConnectors(): boolean {
	return (
		useQuery({ queryKey: syncKeys.serverSharesConnectors, queryFn: getServerSharesConnectors })
			.data === true
	);
}
