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

/** Which part of a connection a failed test points at. */
export type TestFailurePart =
	| "address"
	| "credentials"
	| "permission"
	| "bucket"
	| "cors"
	| "response";

/** A draft field that keeps the connection from being tested or saved. */
export type DraftProblem = { part: TestFailurePart; detail: string };

export type TestResult =
	| { ok: true; detail: string }
	| { ok: false; part: TestFailurePart; detail: string };
