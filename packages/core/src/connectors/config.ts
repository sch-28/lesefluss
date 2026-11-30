import { z } from "zod";

export const S3_REGION_DEFAULT = "auto";

const httpUrl = z.string().min(1).max(2000);

/**
 * What the device keeps of a connection in its secure store: the address,
 * the bucket or catalog and the keys. Never synced, never in a backup.
 */
export const S3ConfigSchema = z.object({
	kind: z.literal("s3"),
	endpoint: httpUrl,
	region: z.string().min(1).max(32),
	bucket: z.string().min(1).max(63),
	prefix: z.string().max(1024),
	pathStyle: z.boolean(),
	accessKeyId: z.string().min(1).max(128),
	secretAccessKey: z.string().min(1).max(256),
	plainHttpConfirmed: z.boolean(),
});

export const OpdsConfigSchema = z.object({
	kind: z.literal("opds"),
	catalogUrl: httpUrl,
	username: z.string().max(256),
	password: z.string().max(1024),
	plainHttpConfirmed: z.boolean(),
});

export const ConnectorConfigSchema = z.discriminatedUnion("kind", [
	S3ConfigSchema,
	OpdsConfigSchema,
]);

export type S3Config = z.infer<typeof S3ConfigSchema>;
export type OpdsConfig = z.infer<typeof OpdsConfigSchema>;
export type ConnectorConfig = z.infer<typeof ConnectorConfigSchema>;

/**
 * A connection whose keys the desktop shell holds (LESE-126.9): the page gets
 * the config with its keys and password empty, and the shell signs each request.
 */
export const HeldConnectorConfigSchema = z.discriminatedUnion("kind", [
	S3ConfigSchema.extend({ accessKeyId: z.literal(""), secretAccessKey: z.literal("") }),
	OpdsConfigSchema.extend({ password: z.literal("") }),
]);

export function withoutCredentials(config: ConnectorConfig): ConnectorConfig {
	return config.kind === "s3"
		? { ...config, accessKeyId: "", secretAccessKey: "" }
		: { ...config, password: "" };
}

/** The most bytes one read may ask for: a page of a comic, or a range a PDF reader wants. */
export const MAX_READ_BYTES = 64 * 1024 * 1024;

/** The most text a listing or catalog page is read to, in characters. */
export const MAX_BODY_CHARS = 1_000_000;

/** Enough bytes for MAX_BODY_CHARS of any text, and one more, so a cut body still shows as cut. */
export const MAX_TEXT_BYTES = MAX_BODY_CHARS * 4 + 1;

/** "", "comics", "/comics/marvel" -> "", "comics/", "comics/marvel/". */
export function normalizePrefix(raw: string): string {
	const trimmed = raw.trim().replace(/^\/+/, "").replace(/\/+$/, "");
	return trimmed ? `${trimmed}/` : "";
}

export function basicAuth(username: string, password: string): string {
	const bytes = new TextEncoder().encode(`${username}:${password}`);
	return `Basic ${btoa(String.fromCharCode(...bytes))}`;
}
