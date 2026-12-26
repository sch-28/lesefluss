import { log } from "../../utils/log";
import { importedDictionaryKeys } from "../db/hooks/query-keys";
import { deleteDictionaryRows, getDictionaryIds } from "../db/queries/dictionaries";
import { freeBytes } from "../originals/stream";
import { queryClient } from "../query-client";
import { importDictionary } from "./import";
import { dictionaryImport, setDictionaryImport } from "./import-state";
import { DictionaryError } from "./stardict/errors";
import { dictionaryIdOfFile, dictionaryStore } from "./store";

export type DictionaryImportResult =
	| { ok: true; name: string }
	| { ok: false; cancelled: true }
	| { ok: false; cancelled: false; message: string };

/** One import at a time; it keeps running when the settings page is left. */
export async function addDictionary(files: readonly File[]): Promise<DictionaryImportResult> {
	if (dictionaryImport.get().status === "running")
		return { ok: false, cancelled: false, message: "A dictionary is already being added." };
	const store = dictionaryStore();
	if (!store)
		return { ok: false, cancelled: false, message: new DictionaryError("UNSUPPORTED").message };
	const controller = new AbortController();
	const label = files.length === 1 ? (files[0]?.name ?? "") : `${files.length} files`;
	const cancel = () => controller.abort();
	setDictionaryImport({ status: "running", label, progress: null, cancel });
	try {
		// The clean-up removes every file no ready dictionary owns, this import's included.
		await cleanup;
		const added = await importDictionary(files, {
			store,
			freeBytes,
			signal: controller.signal,
			onProgress: (progress) => {
				const current = dictionaryImport.get();
				if (current.status === "running") setDictionaryImport({ ...current, progress });
			},
		});
		return { ok: true, name: added.name };
	} catch (err) {
		if (err instanceof DictionaryError) {
			if (err.code === "CANCELLED") return { ok: false, cancelled: true };
			log.warn("dictionaries", "dictionary refused:", err.code);
			return { ok: false, cancelled: false, message: err.message };
		}
		log.error("dictionaries", "adding a dictionary failed:", err);
		return { ok: false, cancelled: false, message: "The dictionary could not be added." };
	} finally {
		setDictionaryImport({ status: "idle" });
		void queryClient.invalidateQueries({ queryKey: importedDictionaryKeys.all });
	}
}

/**
 * Removes what a crashed import left: its `importing` row and words, and every
 * stored file no ready dictionary owns. Runs at start-up, before any import.
 */
export async function cleanUpDictionaries(): Promise<void> {
	const store = dictionaryStore();
	const { ready, importing } = await getDictionaryIds();
	for (const id of importing) await deleteDictionaryRows(id);
	if (!store) return;
	const owned = new Set(ready);
	for (const file of await store.list()) {
		if (!owned.has(dictionaryIdOfFile(file.name)))
			await store.remove(file.name).catch(() => undefined);
	}
	if (importing.length > 0) log("dictionaries", `removed ${importing.length} unfinished imports`);
}

let cleanup: Promise<void> | null = null;

/** Once per app run: a second sweep would remove the files of an import already under way. */
export function startDictionaryCleanup(): void {
	if (cleanup) return;
	cleanup = cleanUpDictionaries().catch((err) =>
		log.warn("dictionaries", "unfinished import cleanup failed:", err),
	);
}
