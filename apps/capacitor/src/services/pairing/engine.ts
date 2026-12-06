import { createPairEngine, type PairSendItem } from "@lesefluss/core/pairing";
import { testConnection } from "../connectors/connections";
import { loadConnectorConfig, saveConnectorConfig } from "../connectors/secrets";
import { queries } from "../db/queries";
import { type DesktopPairing, getDesktopBridge, HAS_DESKTOP_BRIDGE } from "../desktop";

let pageEngine: DesktopPairing | null = null;
let desktopEngine: DesktopPairing | null = null;

/**
 * A connection she received from another account goes on marked as received;
 * the mark comes from this device's row, never from the caller.
 */
export async function withSharedFrom(items: PairSendItem[]): Promise<PairSendItem[]> {
	const rows = new Map((await queries.getAllConnectorsForSync()).map((row) => [row.id, row]));
	return items.map(({ id, label }) => {
		const row = rows.get(id);
		if (!row?.sharedBy || !row.sharedByConnectorId) return { id, label };
		return {
			id,
			label,
			sharedFrom: {
				userId: row.sharedBy,
				connectorId: row.sharedByConnectorId,
				name: row.sharedByName,
			},
		};
	});
}

function markingShared(engine: DesktopPairing): DesktopPairing {
	return {
		...engine,
		sealConnections: async (handle, input) =>
			engine.sealConnections(handle, { ...input, items: await withSharedFrom(input.items) }),
	};
}

/** Null on a desktop shell too old to pair. */
export function getPairEngine(): DesktopPairing | null {
	if (HAS_DESKTOP_BRIDGE) {
		const bridged = getDesktopBridge()?.pairing;
		if (!bridged) return null;
		desktopEngine ??= markingShared(bridged);
		return desktopEngine;
	}
	if (!pageEngine) {
		const engine = createPairEngine({
			loadConfig: loadConnectorConfig,
			saveConfig: (id, config, { remember }) => saveConnectorConfig(id, config, { remember }),
			testConfig: async (config) => {
				const { ok, detail } = await testConnection(config);
				return { ok, detail };
			},
		});
		pageEngine = markingShared({
			createInitiator: (input) => engine.createInitiator(input),
			createResponder: (input) => engine.createResponder(input),
			revealKey: (handle, input) => engine.revealKey(handle, input),
			acceptReveal: (handle, key) => engine.acceptReveal(handle, key),
			acceptProof: (handle, proof) => engine.acceptProof(handle, proof),
			verifyInitiator: (handle, proof) => engine.verifyInitiator(handle, proof),
			sealConfirm: (handle) => engine.sealConfirm(handle),
			sealConnections: (handle, input) => engine.sealConnections(handle, input),
			testWith: (id, credentials) => engine.testWith(id, credentials),
			open: (handle, blob) => engine.open(handle, blob),
			saveReceived: (handle, id, input) => engine.saveReceived(handle, id, input),
			close: async (handle) => engine.close(handle),
		});
	}
	return pageEngine;
}
