import type { DictionaryImportProgress } from "./import";

export type DictionaryImportState =
	| { status: "idle" }
	| {
			status: "running";
			label: string;
			progress: DictionaryImportProgress | null;
			cancel: () => void;
	  };

let state: DictionaryImportState = { status: "idle" };
const listeners = new Set<() => void>();

export function setDictionaryImport(next: DictionaryImportState): void {
	state = next;
	for (const listener of listeners) listener();
}

export const dictionaryImport = {
	get: () => state,
	subscribe(listener: () => void): () => void {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
};
