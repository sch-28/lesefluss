import { checkAddress } from "./address";
import { type ConnectorConfig, ConnectorConfigSchema } from "./config";

// S3 bucket names, and the dotted names older buckets have; nothing that could change a URL's host.
const BUCKET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/** A connection requests can be checked against: the schema, a usable address and bucket. */
export function parseConnectorConfig(value: unknown): ConnectorConfig | null {
	const parsed = ConnectorConfigSchema.safeParse(value);
	if (!parsed.success) return null;
	const config = parsed.data;
	if (!checkAddress(config.kind === "s3" ? config.endpoint : config.catalogUrl).ok) return null;
	if (config.kind === "s3" && !BUCKET.test(config.bucket)) return null;
	return config;
}
