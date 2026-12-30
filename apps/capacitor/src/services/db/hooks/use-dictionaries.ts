import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { removeDictionary, restoreDictionary } from "../../dictionaries";
import { dictionaryImport } from "../../dictionaries/import-state";
import { DEFAULT_LOOKUP_ORDER, type LookupSource, orderedSources } from "../../dictionaries/order";
import { getDictionaries, updateDictionary } from "../queries/dictionaries";
import type { DictionaryRow } from "../schema";
import { importedDictionaryKeys } from "./query-keys";
import { settingsHooks } from "./use-settings";

export function useDictionaries() {
	// Local data: the lookup drawer needs the list offline, where the default mode would pause.
	return useQuery({
		queryKey: importedDictionaryKeys.all,
		queryFn: getDictionaries,
		networkMode: "always",
	});
}

/** Wiktionary and the imported dictionaries in the user's order; undefined while loading. */
export function useLookupSources(): LookupSource[] | undefined {
	const { data: dictionaries } = useDictionaries();
	const { data: settings, isPending } = settingsHooks.useSettings();
	return useMemo(() => {
		if (!dictionaries || isPending) return undefined;
		return orderedSources(
			dictionaries,
			settings
				? { order: settings.dictionaryOrder, wiktionaryEnabled: settings.wiktionaryEnabled }
				: DEFAULT_LOOKUP_ORDER,
		);
	}, [dictionaries, settings, isPending]);
}

export function useUpdateDictionary() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({
			id,
			patch,
		}: {
			id: string;
			patch: Partial<Pick<DictionaryRow, "enabled" | "sourceLang">>;
		}) => updateDictionary(id, patch),
		onSettled: () => qc.invalidateQueries({ queryKey: importedDictionaryKeys.all }),
	});
}

export function useRemoveDictionary() {
	return useMutation({ mutationFn: (id: string) => removeDictionary(id) });
}

export function useRestoreDictionary() {
	return useMutation({ mutationFn: restoreDictionary });
}

export function useDictionaryImport() {
	return useSyncExternalStore(dictionaryImport.subscribe, dictionaryImport.get);
}
