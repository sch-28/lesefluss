export {
	type ConnectorConfig,
	ConnectorConfigSchema,
	type OpdsConfig,
	OpdsConfigSchema,
	S3_REGION_DEFAULT,
	type S3Config,
	S3ConfigSchema,
	type TestFailurePart,
	type TestResult,
} from "@lesefluss/core/connectors";

import type { TestFailurePart } from "@lesefluss/core/connectors";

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
