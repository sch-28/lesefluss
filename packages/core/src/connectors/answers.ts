import { normalizePrefix, type OpdsConfig, type S3Config } from "./config";

export const OPDS_ACCEPT = "application/atom+xml, application/opds+json;q=0.9, */*;q=0.5";

/** Which part of a connection a failed test points at. */
export type TestFailurePart =
	| "address"
	| "credentials"
	| "permission"
	| "bucket"
	| "cors"
	| "response";

export type TestResult =
	| { ok: true; detail: string }
	| { ok: false; part: TestFailurePart; detail: string };

function xmlField(body: string, name: string): string | null {
	return new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1] ?? null;
}

/**
 * The answer to the `s3ListUrl` request as its status and body tell it; null
 * when only the caller can say more (a redirect, a 404, anything else).
 */
export function describeS3List(status: number, body: string, config: S3Config): TestResult | null {
	const where = `${config.bucket}/${normalizePrefix(config.prefix)}`;
	if (status === 200) {
		if (!body.includes("<ListBucketResult")) {
			return { ok: false, part: "address", detail: "No S3 storage answers at this endpoint" };
		}
		const count = Number(xmlField(body, "KeyCount") ?? "0");
		return {
			ok: true,
			detail: count > 0 ? `Can read ${where}` : `Can read ${where} · the folder is empty`,
		};
	}
	switch (xmlField(body, "Code")) {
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
	if (status === 401 || status === 403) {
		return { ok: false, part: "credentials", detail: `Refused (${status}); check the keys` };
	}
	return null;
}

/** A catalog's failed status; null for 200, whose body the caller still has to read. */
export function describeOpdsStatus(status: number, config: OpdsConfig): TestResult | null {
	if (status === 401) {
		return {
			ok: false,
			part: "credentials",
			detail: config.username
				? "The name or password is wrong"
				: "This catalog needs a name and password",
		};
	}
	if (status === 403)
		return { ok: false, part: "permission", detail: "This account may not read the catalog" };
	if (status === 404) return { ok: false, part: "address", detail: "No catalog at this address" };
	if (status !== 200)
		return { ok: false, part: "response", detail: `Unexpected answer (${status})` };
	return null;
}
