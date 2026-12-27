import { Preferences } from "@capacitor/preferences";

const KEY = "sync_server_shares_connectors";
const HIGHLIGHTS_KEY = "sync_server_shares_highlights";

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

/**
 * Whether the last pull found a server that shares highlights with friends;
 * null before any pull, so "not known yet" never passes for "has none": unlike
 * connector sharing, false here skips the unshare confirm when sync is turned off.
 */
export async function getServerSharesHighlights(): Promise<boolean | null> {
	const { value } = await Preferences.get({ key: HIGHLIGHTS_KEY });
	return value === null ? null : value === "1";
}

/** Whether to ask the server which highlights are shared: not once a pull found it without them. */
export function asksServerHighlightShares(flag: boolean | null | undefined): boolean {
	return flag !== undefined && flag !== false;
}

export async function setServerSharesHighlights(shares: boolean): Promise<void> {
	await Preferences.set({ key: HIGHLIGHTS_KEY, value: shares ? "1" : "0" });
}
