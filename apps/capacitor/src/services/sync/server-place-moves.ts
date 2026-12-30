import { Preferences } from "@capacitor/preferences";

const KEY = "sync_server_moves_places";

/** Null until read from Preferences or set by a pull. */
let known: boolean | null = null;

/**
 * Whether the last pull found a server that keeps a moved place; false until a
 * pull says so, so Move offers no connection on an older one. Kept across
 * restarts: a push before the first pull still sends the place revision.
 */
export async function getServerMovesPlaces(): Promise<boolean> {
	if (known === null) {
		const { value } = await Preferences.get({ key: KEY });
		known ??= value === "1";
	}
	return known;
}

/** What the last `getServerMovesPlaces` or pull found, for code that cannot wait. */
export function serverMovesPlacesNow(): boolean {
	return known ?? false;
}

export async function setServerMovesPlaces(moves: boolean): Promise<void> {
	known = moves;
	if (moves) await Preferences.set({ key: KEY, value: "1" });
	else await Preferences.remove({ key: KEY });
}

export function _setServerMovesPlacesForTests(value: boolean | null): void {
	known = value;
}
