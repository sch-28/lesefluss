import { Preferences } from "@capacitor/preferences";

const KEY = "sync_server_moves_places";

/**
 * Whether the last pull found a server that keeps a moved place; false until a
 * pull says so, so Move offers no connection on an older one.
 */
export async function getServerMovesPlaces(): Promise<boolean> {
	const { value } = await Preferences.get({ key: KEY });
	return value === "1";
}

export async function setServerMovesPlaces(moves: boolean): Promise<void> {
	if (moves) await Preferences.set({ key: KEY, value: "1" });
	else await Preferences.remove({ key: KEY });
}
