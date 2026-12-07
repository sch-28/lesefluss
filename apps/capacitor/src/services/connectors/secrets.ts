import { HeldConnectorConfigSchema } from "@lesefluss/core/connectors";
import { registerSecret } from "../../utils/redact";
import { getDesktopBridge } from "../desktop";
import { secureGet, secureRemembered, secureRemove, secureSet } from "./secure-store";
import { type ConnectorConfig, ConnectorConfigSchema } from "./types";

export const CONNECTION_KEYRING_MESSAGE =
	"Can't keep this connection's keys safe on this computer: no keyring found. Install GNOME Keyring or KWallet, then restart Lesefluss.";

/** On the desktop the shell keeps each connection in the keyring; the page never holds its keys. */
const shell = () => getDesktopBridge()?.connectors ?? null;

const keyOf = (connectorId: string) => `connector:${connectorId}`;

// Some OPDS servers (Kavita) put an API key in the catalog address itself.
const ADDRESS_TOKEN_MIN = 16;

function addressTokens(address: string): string[] {
	try {
		const url = new URL(address);
		return [...url.pathname.split("/"), ...url.searchParams.values()].filter(
			(part) => part.length >= ADDRESS_TOKEN_MIN,
		);
	} catch {
		return [];
	}
}

export function secretsOf(config: ConnectorConfig): string[] {
	return config.kind === "s3"
		? [config.secretAccessKey, config.accessKeyId]
		: [config.password, ...addressTokens(config.catalogUrl)];
}

export async function saveConnectorConfig(
	connectorId: string,
	config: ConnectorConfig,
	{ remember = false }: { remember?: boolean } = {},
): Promise<void> {
	const parsed = ConnectorConfigSchema.parse(config);
	for (const secret of secretsOf(parsed)) registerSecret(secret);
	const desktop = shell();
	if (desktop) {
		try {
			await desktop.save(connectorId, parsed);
		} catch (err) {
			if (err instanceof Error && err.message.includes("E_NO_KEYRING"))
				throw new Error(CONNECTION_KEYRING_MESSAGE);
			throw err;
		}
		return;
	}
	await secureSet(keyOf(connectorId), JSON.stringify(parsed), { remember });
}

export function keysRememberedHere(connectorId: string): Promise<boolean> {
	return secureRemembered(keyOf(connectorId));
}

/** Null when this device has no setup for the connection, or what it holds no longer parses. */
export async function loadConnectorConfig(connectorId: string): Promise<ConnectorConfig | null> {
	const desktop = shell();
	if (desktop) {
		const held = HeldConnectorConfigSchema.safeParse(await desktop.get(connectorId));
		if (!held.success) return null;
		for (const secret of secretsOf(held.data)) registerSecret(secret);
		return held.data;
	}
	const raw = await secureGet(keyOf(connectorId));
	if (!raw) return null;
	let json: unknown;
	try {
		json = JSON.parse(raw);
	} catch {
		return null;
	}
	const parsed = ConnectorConfigSchema.safeParse(json);
	if (!parsed.success) return null;
	for (const secret of secretsOf(parsed.data)) registerSecret(secret);
	return parsed.data;
}

export async function hasConnectorConfig(connectorId: string): Promise<boolean> {
	const desktop = shell();
	if (desktop) return (await desktop.get(connectorId)) !== null;
	return (await secureGet(keyOf(connectorId))) !== null;
}

/** Its secrets stay registered for redaction until the app restarts. */
export async function deleteConnectorConfig(connectorId: string): Promise<void> {
	const desktop = shell();
	if (desktop) return desktop.remove(connectorId);
	await secureRemove(keyOf(connectorId));
}
