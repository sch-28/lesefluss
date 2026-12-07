import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { scheduleSyncPush } from "../../sync";
import { forgetTurnedOffLists } from "../../sync/merged-lists";
import { queries } from "../queries";
import type { Settings } from "../schema";
import { settingsKeys } from "./query-keys";

// ─── Query ────────────────────────────────────────────────────────────────────

/**
 * The single RSVP settings row.
 * Seeds defaults on first run (handled inside `queries.getSettings()`).
 *
 * `staleTime: Infinity` + `refetchOnMount: false` is load-bearing. Settings
 * change only through `useSaveSettings`, which invalidates this query in its
 * `onSuccess` after the DB write commits. Without this, a fresh component
 * mount (route change) refetches against the DB and races the debounced write
 * in `useAutoSaveSettings`, clobbering the optimistic cache update.
 */
function useSettings() {
	return useQuery({
		queryKey: settingsKeys.all,
		queryFn: queries.getSettings,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnMount: false,
	});
}

// ─── Mutation ─────────────────────────────────────────────────────────────────

/**
 * Persist a partial settings update to SQLite.
 *
 * Usage:
 *   const save = queryHooks.useSaveSettings();
 *   save.mutate({ wpm: 400 });
 *   // or a full settings object (id + updatedAt stripped automatically):
 *   const { id, updatedAt, ...patch } = settings;
 *   save.mutate(patch);
 *
 * On success, invalidates `settingsKeys.all` so any component reading
 * `useSettings()` receives the updated values.
 */
function useSaveSettings() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (patch: Partial<Omit<Settings, "id" | "updatedAt">>) => {
			await queries.saveSettings(patch);
			await forgetTurnedOffLists(patch);
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: settingsKeys.all });
			scheduleSyncPush(5000);
		},
	});
}

// ─── Exported object ──────────────────────────────────────────────────────────

export const settingsHooks = {
	useSettings,
	useSaveSettings,
};
