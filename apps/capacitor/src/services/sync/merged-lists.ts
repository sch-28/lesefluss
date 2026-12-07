import { Preferences } from "@capacitor/preferences";

/**
 * Whether the last pull merged the account's highlights and glossary entries,
 * so the device's list is the account's full set as of that pull. The server
 * reads a pushed list as the full set (what it leaves out is deleted), so until
 * a pull with that sync on has merged, the push leaves the list out (LESE-248).
 */
export type MergedLists = { highlights: boolean; glossary: boolean };

const KEY = "sync_merged_lists";
const NONE: MergedLists = { highlights: false, glossary: false };

export async function getMergedLists(): Promise<MergedLists> {
	const { value } = await Preferences.get({ key: KEY });
	if (!value) return NONE;
	try {
		const parsed = JSON.parse(value) as Partial<MergedLists> | null;
		return { highlights: parsed?.highlights === true, glossary: parsed?.glossary === true };
	} catch {
		return NONE;
	}
}

export async function setMergedLists(lists: MergedLists): Promise<void> {
	await Preferences.set({ key: KEY, value: JSON.stringify(lists) });
}

/** A toggle turned off: what other devices add meanwhile is not merged, so the list is no full set any more. */
export async function forgetTurnedOffLists(patch: {
	syncHighlights?: boolean;
	syncGlossary?: boolean;
}): Promise<void> {
	if (patch.syncHighlights !== false && patch.syncGlossary !== false) return;
	const merged = await getMergedLists();
	await setMergedLists({
		highlights: merged.highlights && patch.syncHighlights !== false,
		glossary: merged.glossary && patch.syncGlossary !== false,
	});
}

export async function clearMergedLists(): Promise<void> {
	await Preferences.remove({ key: KEY });
}
