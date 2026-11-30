import { registerSecret } from "../../utils/redact";
import { secureGet, secureRemembered, secureRemove, secureSet } from "./secure-store";
import { type ConnectorConfig, ConnectorConfigSchema } from "./types";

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
	await secureSet(keyOf(connectorId), JSON.stringify(parsed), { remember });
}

export function keysRememberedHere(connectorId: string): Promise<boolean> {
	return secureRemembered(keyOf(connectorId));
}

/** Null when this device has no setup for the connection, or what it holds no longer parses. */
export async function loadConnectorConfig(connectorId: string): Promise<ConnectorConfig | null> {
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
	return (await secureGet(keyOf(connectorId))) !== null;
}

/** Its secrets stay registered for redaction until the app restarts. */
export async function deleteConnectorConfig(connectorId: string): Promise<void> {
	await secureRemove(keyOf(connectorId));
}
