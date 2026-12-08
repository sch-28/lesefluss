import { useCallback, useSyncExternalStore } from "react";
import type { ImportRun, ImportSummary } from "./use-storage-browser";

/**
 * A connection's import and its last result, kept outside the page: leaving
 * the storage browser must not stop a folder import (LESE-402), and coming
 * back shows its progress or its result.
 */
export type RunState = { run: ImportRun | null; summary: ImportSummary | null };

const IDLE: RunState = { run: null, summary: null };
const states = new Map<string, RunState>();
const listeners = new Map<string, Set<() => void>>();

export const runStateOf = (connectionId: string): RunState => states.get(connectionId) ?? IDLE;

export function updateRunState(connectionId: string, update: (state: RunState) => RunState): void {
	const next = update(runStateOf(connectionId));
	if (!next.run && !next.summary) states.delete(connectionId);
	else states.set(connectionId, next);
	for (const listener of listeners.get(connectionId) ?? []) listener();
}

/** Whether a storage browser of this connection is open to show the run's end. */
export const isWatched = (connectionId: string): boolean =>
	(listeners.get(connectionId)?.size ?? 0) > 0;

export function useRunState(connectionId: string): RunState {
	const subscribe = useCallback(
		(listener: () => void) => {
			const set = listeners.get(connectionId) ?? new Set();
			listeners.set(connectionId, set);
			set.add(listener);
			return () => {
				set.delete(listener);
				if (set.size === 0) listeners.delete(connectionId);
			};
		},
		[connectionId],
	);
	return useSyncExternalStore(subscribe, () => runStateOf(connectionId));
}
