import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CustomTheme } from "../../../theme/custom-theme";
import { scheduleSyncPush } from "../../sync";
import {
	addCustomTheme,
	getCustomThemes,
	setCustomThemeDeleted,
	updateCustomTheme,
} from "../queries/custom-themes";
import { customThemeKeys } from "./query-keys";

export function useCustomThemes() {
	return useQuery({ queryKey: customThemeKeys.all, queryFn: getCustomThemes });
}

/** Add, edit and delete (or bring back) a custom theme; each refreshes the list. */
export function useCustomThemeMutations() {
	const qc = useQueryClient();
	const refresh = () => {
		qc.invalidateQueries({ queryKey: customThemeKeys.all });
		scheduleSyncPush();
	};
	const add = useMutation({
		mutationFn: (theme: CustomTheme) => addCustomTheme(theme),
		onSuccess: refresh,
	});
	const update = useMutation({
		mutationFn: (theme: CustomTheme) => updateCustomTheme(theme),
		onSuccess: refresh,
	});
	const setDeleted = useMutation({
		mutationFn: (vars: { id: string; deleted: boolean }) =>
			setCustomThemeDeleted(vars.id, vars.deleted),
		onSuccess: refresh,
	});
	return { add, update, setDeleted };
}
