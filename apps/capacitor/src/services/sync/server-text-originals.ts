import { Preferences } from "@capacitor/preferences";

const KEY = "sync_server_yields_text_originals";

/** Whether the last pull found a server where a text book's original sent unasked gives way; false until one says so. */
export async function getServerYieldsTextOriginals(): Promise<boolean> {
	const { value } = await Preferences.get({ key: KEY });
	return value === "1";
}

export async function setServerYieldsTextOriginals(yields: boolean): Promise<void> {
	if (yields) await Preferences.set({ key: KEY, value: "1" });
	else await Preferences.remove({ key: KEY });
}
