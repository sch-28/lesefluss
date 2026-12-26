import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { dictionaryImport } from "../../dictionaries/import-state";
import { getDictionaries } from "../queries/dictionaries";
import { importedDictionaryKeys } from "./query-keys";

export function useDictionaries() {
	// Local data: the lookup drawer needs the list offline, where the default mode would pause.
	return useQuery({
		queryKey: importedDictionaryKeys.all,
		queryFn: getDictionaries,
		networkMode: "always",
	});
}

export function useDictionaryImport() {
	return useSyncExternalStore(dictionaryImport.subscribe, dictionaryImport.get);
}
