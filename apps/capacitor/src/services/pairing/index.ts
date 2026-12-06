import type { PairOffered } from "@lesefluss/core/pairing";
import { IS_BROWSER, IS_DESKTOP } from "../../utils/platform";
import { CONNECTION_KEYRING_MESSAGE, hasConnectorConfig } from "../connectors/secrets";
import { browserProblem, IN_BROWSER } from "../connectors/web-connections";
import { queries } from "../db/queries";
import type { DesktopPairing } from "../desktop";
import { serverNow } from "../sync/server-clock";
import type { ReceiveDeps } from "./receive";

export { getPairEngine } from "./engine";
export { acceptedPairOrigins, pairLinkOrigin } from "./link-origin";
export { onPendingPairCode, setPendingPairCode, takePendingPairCode } from "./pending-code";
export {
	planAll,
	type ReceiveChoice,
	type ReceivePlan,
	type ReceiveResult,
	replaceText,
	saveReceived,
} from "./receive";
export { PairSession, type PairState } from "./session";
export { serverPairTransport } from "./transport";

/** What the receiving device shows as the sender. */
export function pairDeviceName(): string {
	if (IS_DESKTOP) return "Desktop app";
	if (IS_BROWSER) return "Browser";
	return "Android app";
}

/** `senderName`: the other account's name from the relay; none between one account's devices. */
export function receiveDeps(
	engine: DesktopPairing,
	handle: string,
	senderName: string | null = null,
): ReceiveDeps {
	return {
		senderName,
		rows: () => queries.getAllConnectorsForSync(),
		connectedHere: hasConnectorConfig,
		browserProblem: (offered: PairOffered) =>
			IN_BROWSER ? (browserProblem(offered.config)?.detail ?? null) : null,
		saveKeys: async (id, input) => {
			try {
				await engine.saveReceived(handle, id, input);
			} catch (err) {
				if (err instanceof Error && err.message.includes("E_NO_KEYRING"))
					throw new Error(CONNECTION_KEYRING_MESSAGE);
				throw new Error("It could not be saved on this device");
			}
		},
		putRow: (row) => queries.putConnector(row),
		now: serverNow,
	};
}
