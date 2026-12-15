import { Preferences } from "@capacitor/preferences";
import type { Collection } from "../db/schema";

/** `collectionId:updatedAt` of refusals the user was told about; any edit of the collection makes its refusal news again. */
const REPORTED_KEY = "sync_collection_cover_reported";

export type KeptCollectionCover = { id: string; name: string };

const listeners = new Set<(kept: KeptCollectionCover[]) => void>();

export function onCollectionCoversKept(
	listener: (kept: KeptCollectionCover[]) => void,
): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

async function getReported(): Promise<Set<string>> {
	const { value } = await Preferences.get({ key: REPORTED_KEY });
	try {
		const parsed: unknown = value ? JSON.parse(value) : [];
		if (Array.isArray(parsed)) return new Set(parsed.filter((key) => typeof key === "string"));
	} catch {}
	return new Set();
}

/**
 * Every push resends every collection, so a full account refuses the same
 * picture each time: only a refusal the user has not heard of is announced.
 * A picture that stops being refused is forgotten, so a later refusal of it
 * is news again.
 */
export async function reportRefusedCollectionCovers(
	refusedIds: readonly string[],
	pushed: readonly Collection[],
): Promise<void> {
	const refused = new Set(refusedIds);
	const reported = await getReported();
	const now = new Set<string>();
	const fresh: KeptCollectionCover[] = [];
	for (const collection of pushed) {
		if (!refused.has(collection.id)) continue;
		const key = `${collection.id}:${collection.updatedAt}`;
		now.add(key);
		if (!reported.has(key)) fresh.push({ id: collection.id, name: collection.name });
	}
	const isSame = now.size === reported.size && [...now].every((key) => reported.has(key));
	if (!isSame && now.size === 0) await Preferences.remove({ key: REPORTED_KEY });
	else if (!isSame) await Preferences.set({ key: REPORTED_KEY, value: JSON.stringify([...now]) });
	if (fresh.length > 0) for (const listener of listeners) listener(fresh);
}

/** Another account may refuse the same picture: what this one was told says nothing about it. */
export async function clearReportedCollectionCovers(): Promise<void> {
	await Preferences.remove({ key: REPORTED_KEY });
}

export function keptCollectionCoverMessage(kept: readonly KeptCollectionCover[]): string {
	const [first] = kept;
	const what =
		kept.length === 1
			? `The picture of "${first.name}" is`
			: `${kept.length} collection pictures are`;
	return `Not enough space in Lesefluss cloud. ${what} not backed up.`;
}
