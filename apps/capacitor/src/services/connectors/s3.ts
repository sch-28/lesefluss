import {
	canonicalQuery,
	checkAddress,
	EMPTY_PAYLOAD_SHA256,
	isS3PathStyle,
	normalizePrefix,
	plainHttpHostOf,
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

/** ListObjectsV2 for one key under the prefix: the cheapest request that proves reading works. */
export function listUrl(config: S3Config): string {
	const endpoint = new URL(config.endpoint.trim());
	const query = canonicalQuery({
		"list-type": "2",
		"max-keys": "1",
		...(normalizePrefix(config.prefix) ? { prefix: normalizePrefix(config.prefix) } : {}),
	});
	return isS3PathStyle(config)
		? `${endpoint.protocol}//${endpoint.host}/${config.bucket}?${query}`
		: `${endpoint.protocol}//${config.bucket}.${endpoint.host}/?${query}`;
}

function xmlField(body: string, name: string): string | null {
	return new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1] ?? null;
}

export function describeS3Answer(res: ConnectorResponse, config: S3Config): TestResult {
	const where = `${config.bucket}/${normalizePrefix(config.prefix)}`;
	if (res.status === 200) {
		if (!res.body.includes("<ListBucketResult")) {
			return { ok: false, part: "address", detail: "No S3 storage answers at this endpoint" };
		}
		const count = Number(xmlField(res.body, "KeyCount") ?? "0");
		return {
			ok: true,
			detail: count > 0 ? `Can read ${where}` : `Can read ${where} · the folder is empty`,
		};
	}
	const code = xmlField(res.body, "Code");
	switch (code) {
		case "InvalidAccessKeyId":
			return { ok: false, part: "credentials", detail: "The access key ID is not known here" };
		case "SignatureDoesNotMatch":
			return { ok: false, part: "credentials", detail: "The secret access key does not match" };
		case "RequestTimeTooSkewed":
			return {
				ok: false,
				part: "credentials",
				detail: "This device's clock is off; set it right and test again",
			};
		case "AccessDenied":
			return { ok: false, part: "permission", detail: `The key may not list ${where}` };
		case "NoSuchBucket":
			return { ok: false, part: "bucket", detail: `No bucket ${config.bucket} at this endpoint` };
		case "AuthorizationHeaderMalformed":
		case "PermanentRedirect":
		case "IllegalLocationConstraintException":
			return { ok: false, part: "address", detail: "Wrong region for this bucket" };
	}
	if (res.status === 401 || res.status === 403) {
		return { ok: false, part: "credentials", detail: `Refused (${res.status}); check the keys` };
	}
	// After the codes: a wrong region answers 301 PermanentRedirect with no Location.
	const redirect = describeRedirect(res, listUrl(config));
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
	const url = listUrl(config);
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
