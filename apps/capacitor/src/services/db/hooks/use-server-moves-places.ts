import { useQuery } from "@tanstack/react-query";
import { getServerMovesPlaces } from "../../sync/server-place-moves";
import { syncKeys } from "./query-keys";

export function useServerMovesPlaces(): boolean {
	return (
		useQuery({ queryKey: syncKeys.serverMovesPlaces, queryFn: getServerMovesPlaces }).data === true
	);
}
