export {
	type ConnectorConfig,
	ConnectorConfigSchema,
	type OpdsConfig,
	OpdsConfigSchema,
	S3_REGION_DEFAULT,
	type S3Config,
	S3ConfigSchema,
} from "@lesefluss/core/connectors";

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
