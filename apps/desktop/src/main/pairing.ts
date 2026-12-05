import { type BrowserWindow, dialog, ipcMain } from "electron";
import { createPairEngine } from "../../../../packages/core/src/pairing";
import { CHANNELS } from "../shared/ipc-contract";
import { connectorStore } from "./connectors";
import { senderWindow } from "./ipc";
import { createPairCallHandler } from "./pairing-calls";

/** The native question before keys leave this computer: the page cannot answer it for the user. */
export async function confirmSendDialog(
	win: BrowserWindow | null,
	{ checkWord, labels }: { checkWord: string; labels: string[] },
): Promise<boolean> {
	const options = {
		type: "question" as const,
		buttons: ["Send", "Cancel"],
		defaultId: 1,
		cancelId: 1,
		noLink: true,
		title: "Send connections",
		message: `Send ${labels.length === 1 ? "this connection" : `these ${labels.length} connections`}, keys included, to the other device?`,
		detail: `${labels.join("\n")}\n\nOnly if the other device shows: ${checkWord}`,
	};
	const { response } = win
		? await dialog.showMessageBox(win, options)
		: await dialog.showMessageBox(options);
	return response === 0;
}

/** Pairing runs here, so the page never holds a key (LESE-364). */
export function registerPairingHandlers(): void {
	let caller: BrowserWindow | null = null;
	const engine = createPairEngine({
		loadConfig: (id) => connectorStore().get(id),
		// `remember` is the browser's choice; here keys always go to the keyring.
		saveConfig: (id, config) => connectorStore().save(id, config),
		confirmSend: (question) => confirmSendDialog(caller, question),
	});
	const call = createPairCallHandler(engine);
	ipcMain.handle(CHANNELS.pairCall, (event, payload: unknown) => {
		caller = senderWindow(event);
		return call(payload);
	});
}
