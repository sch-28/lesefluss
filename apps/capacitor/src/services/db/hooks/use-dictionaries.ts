import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { dictionaryImport } from "../../dictionaries/import-state";
import { getDictionaries } from "../queries/dictionaries";
import { importedDictionaryKeys } from "./query-keys";

export function useDictionaries() {
	return useQuery({ queryKey: importedDictionaryKeys.all, queryFn: getDictionaries });
}

export function useDictionaryImport() {
	return useSyncExternalStore(dictionaryImport.subscribe, dictionaryImport.get);
}
