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

export type DraftField =
	| "endpoint"
	| "bucket"
	| "region"
	| "accessKeyId"
	| "secretAccessKey"
	| "catalogUrl"
	| "username";

/** What keeps a draft from being tested or saved; `field` is the input it shows at. */
export type DraftProblem = { part: TestFailurePart; detail: string; field?: DraftField };

export type TestResult =
	| { ok: true; detail: string }
	| { ok: false; part: TestFailurePart; detail: string };
