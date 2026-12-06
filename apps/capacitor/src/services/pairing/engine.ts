import { createPairEngine } from "@lesefluss/core/pairing";
import { testConnection } from "../connectors/connections";
import { loadConnectorConfig, saveConnectorConfig } from "../connectors/secrets";
import { type DesktopPairing, getDesktopBridge, HAS_DESKTOP_BRIDGE } from "../desktop";

let pageEngine: DesktopPairing | null = null;

/** Null on a desktop shell too old to pair. */
export function getPairEngine(): DesktopPairing | null {
	if (HAS_DESKTOP_BRIDGE) return getDesktopBridge()?.pairing ?? null;
	if (!pageEngine) {
		const engine = createPairEngine({
			loadConfig: loadConnectorConfig,
			saveConfig: (id, config, { remember }) => saveConnectorConfig(id, config, { remember }),
			testConfig: async (config) => {
				const { ok, detail } = await testConnection(config);
				return { ok, detail };
			},
		});
		pageEngine = {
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
		};
	}
	return pageEngine;
}
