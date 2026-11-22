import { Preferences } from "@capacitor/preferences";

const KEY = "sync_server_older";
const DISMISSED = "dismissed";

export type ServerOlder = { isOlder: boolean; isDismissed: boolean };

/**
 * The sync server pre-dates book revisions (any release before 3.0). It would
 * store a revised or re-tokenized text over the account's and hand it to 2.2
 * clients counting the old words, so this device neither pulls nor pushes.
 */
export class ServerOlderError extends Error {
	constructor() {
		super(
			"Your sync server runs an older Lesefluss. Sync is paused until it is updated; nothing on this device is lost.",
		);
		this.name = "ServerOlderError";
	}
}

export async function getServerOlder(): Promise<ServerOlder> {
	const { value } = await Preferences.get({ key: KEY });
	return { isOlder: value !== null, isDismissed: value === DISMISSED };
}

/** Keeps a dismissal while the server stays older. */
export async function setServerOlder(isOlder: boolean): Promise<void> {
	if (!isOlder) {
		await Preferences.remove({ key: KEY });
		return;
	}
	const { value } = await Preferences.get({ key: KEY });
	if (value === null) await Preferences.set({ key: KEY, value: "1" });
}

export async function dismissServerOlderNotice(): Promise<void> {
	if ((await getServerOlder()).isOlder) await Preferences.set({ key: KEY, value: DISMISSED });
}

export async function clearServerOlder(): Promise<void> {
	await Preferences.remove({ key: KEY });
}
