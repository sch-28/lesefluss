import {
	type ConnectorConfig,
	ConnectorConfigSchema,
	checkAddress,
	isS3PathStyle,
} from "../../../../packages/core/src/connectors";
import type { SecretStore } from "./secret-store";

/** Any request, connection or stream main will not serve; never says which check failed. */
export const E_CONNECTOR_REFUSED = "E_CONNECTOR_REFUSED";
export const E_CONNECTOR_CONFIG = "E_CONNECTOR_CONFIG";

const CONNECTOR_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CONNECTOR_KEY = /^connector-config:[A-Za-z0-9_-]{1,64}$/;
// S3 bucket names, and the dotted names older buckets have; nothing that could change a URL's host.
const BUCKET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/** The keys of the connectors' own store; the page's secrets channels never accept them. */
export function isConnectorKey(key: unknown): key is string {
	return typeof key === "string" && CONNECTOR_KEY.test(key);
}

export function isConnectorId(id: unknown): id is string {
	return typeof id === "string" && CONNECTOR_ID.test(id);
}

/** A connection main can check requests against: the schema, a usable address and bucket. */
export function parseConnectorConfig(value: unknown): ConnectorConfig | null {
	const parsed = ConnectorConfigSchema.safeParse(value);
	if (!parsed.success) return null;
	const config = parsed.data;
	if (!checkAddress(config.kind === "s3" ? config.endpoint : config.catalogUrl).ok) return null;
	if (config.kind === "s3" && !BUCKET.test(config.bucket)) return null;
	return config;
}

/** Where a connection's requests go: scheme, host and port, with an S3 bucket's own host. */
function requestOrigin(value: unknown): string | null {
	if (!value || typeof value !== "object") return null;
	const { kind, endpoint, catalogUrl, bucket, pathStyle } = value as Record<string, unknown>;
	const raw = kind === "s3" ? endpoint : kind === "opds" ? catalogUrl : null;
	if (typeof raw !== "string") return null;
	try {
		const url = new URL(raw.trim());
		const virtualHost =
			kind === "s3" &&
			typeof bucket === "string" &&
			!isS3PathStyle({ endpoint: raw, pathStyle: pathStyle !== false });
		return `${url.protocol}//${virtualHost ? `${bucket}.` : ""}${url.host}`.toLowerCase();
	} catch {
		return null;
	}
}

export type ConnectorStore = {
	/**
	 * Rejects with E_NO_KEYRING when the computer has no keyring to encrypt with.
	 * Keys belong to the address they were entered for: a save that moves the
	 * connection to another scheme, host or port drops the stored config first,
	 * so a refused save leaves the connection to be set up again.
	 */
	save(id: unknown, config: unknown): Promise<void>;
	get(id: unknown): Promise<ConnectorConfig | null>;
	remove(id: unknown): Promise<void>;
	clear(): Promise<void>;
};

export function createConnectorStore(secrets: SecretStore): ConnectorStore {
	const keyOf = (id: unknown) => {
		if (!isConnectorId(id)) throw new Error(E_CONNECTOR_REFUSED);
		return `connector-config:${id}`;
	};
	return {
		async save(id, value) {
			const key = keyOf(id);
			const stored = await secrets.get(key);
			if (stored !== null) {
				let storedOrigin: string | null = null;
				try {
					storedOrigin = requestOrigin(JSON.parse(stored));
				} catch {}
				const origin = requestOrigin(value);
				if (!origin || origin !== storedOrigin) await secrets.remove(key);
			}
			const config = parseConnectorConfig(value);
			if (!config) throw new Error(E_CONNECTOR_CONFIG);
			await secrets.set(key, JSON.stringify(config));
		},
		async get(id) {
			const raw = await secrets.get(keyOf(id));
			if (!raw) return null;
			try {
				return parseConnectorConfig(JSON.parse(raw));
			} catch {
				return null;
			}
		},
		remove: (id) => secrets.remove(keyOf(id)),
		clear: () => secrets.clear(),
	};
}
