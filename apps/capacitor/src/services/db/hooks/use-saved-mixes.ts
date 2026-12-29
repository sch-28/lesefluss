import type { AmbienceMix } from "@lesefluss/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { scheduleSyncPush } from "../../sync";
import {
	addSavedMix,
	getSavedMixes,
	renameSavedMix,
	type SavedMix,
	setSavedMixDeleted,
	updateSavedMix,
} from "../queries/saved-mixes";
import { savedMixKeys } from "./query-keys";

export function useSavedMixes() {
	return useQuery({ queryKey: savedMixKeys.all, queryFn: getSavedMixes });
}

/** Add, rename, update and delete (or bring back) a saved mix; each refreshes the list. */
export function useSavedMixMutations() {
	const qc = useQueryClient();
	const onSuccess = () => {
		scheduleSyncPush();
		return qc.invalidateQueries({ queryKey: savedMixKeys.all });
	};
	const add = useMutation({ mutationFn: (mix: SavedMix) => addSavedMix(mix), onSuccess });
	const rename = useMutation({
		mutationFn: (vars: { id: string; name: string }) => renameSavedMix(vars.id, vars.name),
		onSuccess,
	});
	const update = useMutation({
		mutationFn: (vars: { id: string; mix: AmbienceMix }) => updateSavedMix(vars.id, vars.mix),
		onSuccess,
	});
	const setDeleted = useMutation({
		mutationFn: (vars: { id: string; deleted: boolean }) =>
			setSavedMixDeleted(vars.id, vars.deleted),
		onSuccess,
	});
	return { add, rename, update, setDeleted };
}
