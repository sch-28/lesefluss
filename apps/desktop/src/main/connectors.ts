import { lookup } from "node:dns/promises";
import path from "node:path";
import { app, ipcMain, type WebContents } from "electron";
import { withoutCredentials } from "../../../../packages/core/src/connectors";
import { CHANNELS } from "../shared/ipc-contract";
import { createCheckedFetch } from "./connector-fetch";
import { createConnectorHttp, isLinkLocalAddress } from "./connector-http";
import { type ConnectorStore, createConnectorStore, isConnectorKey } from "./connector-store";
import { createConnectorWrite } from "./connector-write";
import { DEV_URL } from "./dev-env";
import { e2eKeyring } from "./e2e-hooks";
import { senderWindow } from "./ipc";
import { type KeyTestBudget, pageKeyTests } from "./key-test-budget";
import { safeStorageCipher } from "./keyring";
import { isAppNavigation } from "./navigation";
import { originals } from "./originals";
import { APP_ORIGIN } from "./protocol";
import { createSecretStore } from "./secret-store";

let store: ConnectorStore | null = null;

// Its own file, so the page's secrets channels can neither read nor wipe a connection's keys.
export function connectorStore(): ConnectorStore {
	store ??= createConnectorStore(
		createSecretStore(
			path.join(app.getPath("userData"), "connectors.json"),
			e2eKeyring() ?? safeStorageCipher,
			isConnectorKey,
		),
	);
	return store;
}

const idOf = (payload: unknown) => (payload as { id?: unknown } | null)?.id;

function transportDeps(draftTests?: KeyTestBudget, untestedIds?: Set<string>) {
	return {
		draftTests,
		untestedIds,
		config: (id: string) => connectorStore().get(id),
		fetch: createCheckedFetch((address) => !isLinkLocalAddress(address)),
		lookup: async (hostname: string) =>
			(await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address),
	};
}

export function newConnectorHttp(draftTests?: KeyTestBudget, untestedIds?: Set<string>) {
	return createConnectorHttp(transportDeps(draftTests, untestedIds));
}

export function registerConnectorHandlers(): void {
	// Saving keys and opening them by id would otherwise test keys past the budget.
	const untestedIds = new Set<string>();
	const http = newConnectorHttp(pageKeyTests, untestedIds);
	const writer = createConnectorWrite({
		...transportDeps(pageKeyTests, untestedIds),
		isShared: (id) => connectorStore().isShared(id),
		readOriginal: (name, offset, length) => originals().readRange(name, offset, length),
	});
	const watched = new Set<number>();
	const ownerOf = (sender: WebContents) => {
		if (!watched.has(sender.id)) {
			watched.add(sender.id);
			const drop = () => http.drop(sender.id);
			sender.once("destroyed", () => {
				watched.delete(sender.id);
				drop();
			});
			sender.on("render-process-gone", drop);
			// A blocked link to another site starts a navigation too; the page stays.
			sender.on("did-start-navigation", (event) => {
				if (!event.isMainFrame || event.isSameDocument) return;
				if (isAppNavigation(event.url, APP_ORIGIN, DEV_URL)) drop();
			});
		}
		return sender.id;
	};

	ipcMain.handle(CHANNELS.connectorsSave, async (event, payload: unknown) => {
		senderWindow(event);
		const config = (payload as { config?: unknown } | null)?.config;
		const id = idOf(payload);
		await connectorStore().save(id, config);
		if (typeof id === "string") untestedIds.add(id);
	});
	ipcMain.handle(CHANNELS.connectorsGet, async (event, payload: unknown) => {
		senderWindow(event);
		const config = await connectorStore().get(idOf(payload));
		return config && withoutCredentials(config);
	});
	ipcMain.handle(CHANNELS.connectorsRemove, (event, payload: unknown) => {
		senderWindow(event);
		return connectorStore().remove(idOf(payload));
	});
	ipcMain.handle(CHANNELS.connectorsClear, (event) => {
		senderWindow(event);
		http.drop(event.sender.id);
		return connectorStore().clear();
	});
	ipcMain.handle(CHANNELS.connectorsOpen, (event, payload: unknown) => {
		senderWindow(event);
		return http.open(ownerOf(event.sender), payload);
	});
	ipcMain.handle(CHANNELS.connectorsRead, (event, payload: unknown) => {
		senderWindow(event);
		return http.read(ownerOf(event.sender), (payload as { stream?: unknown } | null)?.stream);
	});
	ipcMain.handle(CHANNELS.connectorsWrite, (event, payload: unknown) => {
		senderWindow(event);
		return writer.write(event.sender.id, payload);
	});
	ipcMain.handle(CHANNELS.connectorsCancel, (event, payload: unknown) => {
		senderWindow(event);
		http.cancel(ownerOf(event.sender), (payload as { stream?: unknown } | null)?.stream);
	});
}
