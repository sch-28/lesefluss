import { normalizePrefix, type OpdsConfig, type S3Config } from "./config";
import { s3ListUrl } from "./s3-list";

export const OPDS_ACCEPT = "application/atom+xml, application/opds+json;q=0.9, */*;q=0.5";

/** Which part of a connection a failed test points at. */
export type TestFailurePart =
	| "address"
	| "credentials"
	| "permission"
	| "bucket"
	| "cors"
	| "response"
	| "limit";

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

/** The parts of an answer a connection test reads, the same in the page and the desktop's main. */
export type TestAnswer = { status: number; body: string; location: string | null };

/** A connector follows no redirect; the test names where the server points instead. */
export function describeRedirect(answer: TestAnswer, requestUrl: string): TestResult | null {
	if (answer.status < 300 || answer.status >= 400) return null;
	let target: string | null = null;
	try {
		if (answer.location) target = new URL(answer.location, requestUrl).host;
	} catch {
		target = null;
	}
	return {
		ok: false,
		part: "address",
		detail: target
			? `The server sends this address on to ${target}`
			: `The server sends this address elsewhere (${answer.status})`,
	};
}

export function describeS3Answer(answer: TestAnswer, config: S3Config): TestResult {
	const known = describeS3List(answer.status, answer.body, config);
	if (known) return known;
	// After the codes: a wrong region answers 301 PermanentRedirect with no Location.
	const redirect = describeRedirect(answer, s3ListUrl(config));
	if (redirect) return redirect;
	if (answer.status === 404) {
		return {
			ok: false,
			part: "address",
			detail: "Not found; check the endpoint, or try path-style addressing",
		};
	}
	return { ok: false, part: "response", detail: `Unexpected answer (${answer.status})` };
}

function catalogTitle(body: string): string | null {
	const atom = /<feed[\s>][\s\S]*?<title[^>]*>([^<]{1,200})<\/title>/.exec(body)?.[1];
	if (atom) return atom.trim();
	try {
		const json = JSON.parse(body) as { metadata?: { title?: unknown } };
		return typeof json.metadata?.title === "string" ? json.metadata.title.slice(0, 200) : null;
	} catch {
		return null;
	}
}

function looksLikeCatalog(body: string): boolean {
	if (/<feed[\s>]/.test(body)) return true;
	try {
		const json = JSON.parse(body) as Record<string, unknown>;
		return "navigation" in json || "publications" in json || "groups" in json || "metadata" in json;
	} catch {
		return false;
	}
}

export function describeOpdsAnswer(
	answer: TestAnswer,
	config: OpdsConfig,
	requestUrl: string,
): TestResult {
	const redirect = describeRedirect(answer, requestUrl);
	if (redirect) return redirect;
	const failed = describeOpdsStatus(answer.status, config);
	if (failed) return failed;
	if (!looksLikeCatalog(answer.body)) {
		return {
			ok: false,
			part: "address",
			detail: "This address answers, but not with an OPDS catalog",
		};
	}
	const title = catalogTitle(answer.body);
	return { ok: true, detail: title ? `Can read ${title}` : "Can read the catalog" };
}
