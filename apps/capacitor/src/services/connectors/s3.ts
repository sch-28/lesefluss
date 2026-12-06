import {
	checkAddress,
	describeS3List,
	EMPTY_PAYLOAD_SHA256,
	plainHttpHostOf,
	s3ListUrl,
	signV4,
} from "@lesefluss/core/connectors";
import {
	type ConnectionRef,
	ConnectorHttpError,
	type ConnectorResponse,
	connectorRequest,
	describeHttpError,
	describeRedirect,
	reachableIgnoringCors,
} from "./connector-http";
import type { DraftProblem, S3Config, TestResult } from "./types";

// S3's own naming rules; R2, B2, Wasabi and MinIO keep to them.
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION = /^[a-z0-9-]{1,32}$/;

export function checkS3Fields(config: S3Config): DraftProblem | null {
	const address = checkAddress(config.endpoint);
	if (!address.ok) return { part: "address", detail: address.reason, field: "endpoint" };
	if (address.url.pathname !== "/" || address.url.search) {
		return {
			part: "address",
			detail: "Enter the endpoint without a path; the folder goes under Folder",
			field: "endpoint",
		};
	}
	if (!BUCKET.test(config.bucket)) {
		return {
			part: "bucket",
			detail: "Bucket names are 3 to 63 lower-case letters, digits, dots or dashes",
			field: "bucket",
		};
	}
	if (!REGION.test(config.region)) {
		return {
			part: "address",
			detail: "Region is a short code like auto or us-east-1",
			field: "region",
		};
	}
	if (!config.accessKeyId.trim() || /\s/.test(config.accessKeyId.trim()))
		return { part: "credentials", detail: "Enter the access key ID", field: "accessKeyId" };
	if (!config.secretAccessKey) {
		return { part: "credentials", detail: "Enter the secret access key", field: "secretAccessKey" };
	}
	return null;
}

export function describeS3Answer(res: ConnectorResponse, config: S3Config): TestResult {
	const known = describeS3List(res.status, res.body, config);
	if (known) return known;
	// After the codes: a wrong region answers 301 PermanentRedirect with no Location.
	const redirect = describeRedirect(res, s3ListUrl(config));
	if (redirect) return redirect;
	if (res.status === 404) {
		return {
			ok: false,
			part: "address",
			detail: "Not found; check the endpoint, or try path-style addressing",
		};
	}
	return { ok: false, part: "response", detail: `Unexpected answer (${res.status})` };
}

/**
 * `inBrowser`: a request the browser hid is told apart as a CORS rule or an
 * unreachable host by asking again without reading the answer.
 */
export async function testS3(
	config: S3Config,
	now = new Date(),
	inBrowser = false,
	connection: ConnectionRef = { draft: config },
): Promise<TestResult> {
	// A saved connection's keys stay with the desktop shell, which signs for it.
	const problem = "draft" in connection ? checkS3Fields(config) : null;
	if (problem) return { ok: false, part: problem.part, detail: problem.detail };
	const url = s3ListUrl(config);
	const headers = await signV4(
		"GET",
		url,
		{ "x-amz-content-sha256": EMPTY_PAYLOAD_SHA256 },
		{
			accessKeyId: config.accessKeyId.trim(),
			secretAccessKey: config.secretAccessKey,
			region: config.region,
			service: "s3",
		},
		now,
	);
	try {
		const res = await connectorRequest({
			url,
			method: "GET",
			headers,
			plainHttpHost: plainHttpHostOf(config),
			connection,
		});
		return describeS3Answer(res, config);
	} catch (err) {
		const host = new URL(url).host;
		if (inBrowser && err instanceof ConnectorHttpError && err.kind === "cors") {
			return (await reachableIgnoringCors(url))
				? {
						ok: false,
						part: "cors",
						detail: `${host} answers, but its CORS rule does not let this site read it. Add the rule shown above to the bucket.`,
					}
				: {
						ok: false,
						part: "address",
						detail: `No answer from ${host}; check the endpoint and bucket`,
					};
		}
		return describeHttpError(err, host);
	}
}
