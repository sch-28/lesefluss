import { type BrowserWindow, dialog, ipcMain } from "electron";
import { createPairEngine, type PairSendQuestion } from "../../../../packages/core/src/pairing";
import { CHANNELS } from "../shared/ipc-contract";
import { connectorStore, newConnectorHttp } from "./connectors";
import { senderWindow } from "./ipc";
import { pageKeyTests } from "./key-test-budget";
import { createPairKeyTest } from "./pair-key-test";
import { sendQuestionText } from "./pair-send-question";
import { createPairCallHandler, markingSharedSaves } from "./pairing-calls";

/** The native question before keys leave this computer: the page cannot answer it for the user. */
export async function confirmSendDialog(
	win: BrowserWindow | null,
	question: PairSendQuestion,
): Promise<boolean> {
	const options = {
		type: "question" as const,
		buttons: ["Send", "Cancel"],
		defaultId: 1,
		cancelId: 1,
		noLink: true,
		title: "Send connections",
		...sendQuestionText(question),
	};
	const { response } = win
		? await dialog.showMessageBox(win, options)
		: await dialog.showMessageBox(options);
	return response === 0;
}

/** Pairing runs here, so the page never holds a key (LESE-364). */
export function registerPairingHandlers(): void {
	let caller: BrowserWindow | null = null;
	const base = createPairEngine({
		loadConfig: (id) => connectorStore().get(id),
		// `remember` is the browser's choice; here keys always go to the keyring.
		saveConfig: (id, config) => connectorStore().save(id, config),
		confirmSend: (question) => confirmSendDialog(caller, question),
		testConfig: createPairKeyTest(newConnectorHttp()),
	});
	const engine = markingSharedSaves(base, (id) => connectorStore().markShared(id));
	const call = createPairCallHandler(engine, { keyTests: pageKeyTests });
	ipcMain.handle(CHANNELS.pairCall, (event, payload: unknown) => {
		caller = senderWindow(event);
		return call(payload);
	});
}
