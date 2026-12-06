import { Preferences } from "@capacitor/preferences";

const KEY = "sync_server_shares_connectors";

/**
 * Whether the last pull found a server that relays connections between
 * accounts; false until a pull says so, so Share stays hidden on an older one.
 */
export async function getServerSharesConnectors(): Promise<boolean> {
	const { value } = await Preferences.get({ key: KEY });
	return value === "1";
}

export async function setServerSharesConnectors(shares: boolean): Promise<void> {
	if (shares) await Preferences.set({ key: KEY, value: "1" });
	else await Preferences.remove({ key: KEY });
}
