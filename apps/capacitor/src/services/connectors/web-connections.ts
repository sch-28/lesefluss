import { WEB_S3_PROVIDERS, webS3ProviderOf } from "@lesefluss/core";
import { checkAddress, normalizePrefix } from "@lesefluss/core/connectors";
import { testS3 } from "./s3";
import { s3Source } from "./s3-source";
import type { ConnectorConfig, DraftProblem, S3Config, TestResult } from "./types";

/**
 * The web build reaches the user's storage from the browser: S3 only, at the
 * hosts its CSP lists, over https (LESE-270.7). Android reaches any host.
 */
export const IN_BROWSER = import.meta.env.VITE_WEB_BUILD === "true";

const PROVIDER_NAMES = WEB_S3_PROVIDERS.map((p) => p.name).join(", ");

/** The providers in a sentence: "A, B or C". */
export const WEB_PROVIDERS_IN_WORDS = PROVIDER_NAMES.replace(/, ([^,]*)$/, " or $1");

/** What keeps a connection from working in the browser, or null. */
export function browserProblem(config: ConnectorConfig): DraftProblem | null {
	if (config.kind !== "s3") {
		return {
			part: "address",
			detail:
				"OPDS catalogs connect in the Android and desktop apps. In the browser, only S3 storage works.",
		};
	}
	const address = checkAddress(config.endpoint);
	if (!address.ok) return null;
	if (address.url.protocol !== "https:")
		return {
			part: "address",
			detail: "The browser reaches storage over https only.",
			field: "endpoint",
		};
	// A `https://*.host` CSP source allows the default port only.
	if (!webS3ProviderOf(address.url.hostname) || address.url.port !== "") {
		return {
			part: "address",
			detail: `The browser may only reach ${PROVIDER_NAMES}. This host works in the Android and desktop apps.`,
			field: "endpoint",
		};
	}
	return null;
}

/**
 * The CORS rule a bucket needs before this site may read it: GET and HEAD
 * only, the signed request's headers and Range, and the answer headers a
 * ranged read is checked by. `write` adds what storing books needs, for a
 * bucket whose storing the user tests.
 */
export function corsRuleFor(origin: string, { write = false }: { write?: boolean } = {}): string {
	return JSON.stringify(
		[
			{
				AllowedOrigins: [origin],
				AllowedMethods: write ? ["GET", "HEAD", "PUT", "POST", "DELETE"] : ["GET", "HEAD"],
				AllowedHeaders: [
					"authorization",
					"range",
					"x-amz-content-sha256",
					"x-amz-date",
					...(write ? ["content-type", "if-none-match"] : []),
				],
				ExposeHeaders: ["Content-Length", "Content-Range", "Content-Type", "ETag"],
				MaxAgeSeconds: 3600,
			},
		],
		null,
		2,
	);
}

const BLOCKED_PARTS =
	"Listing works, but reading files is blocked: the CORS rule must allow the Range header and expose Content-Range.";

/**
 * The test the browser runs: the listing, then one byte of the first file,
 * since a CORS rule that lets the listing through can still hide the
 * Content-Range every streamed page is checked by.
 */
export async function testS3InBrowser(config: S3Config): Promise<TestResult> {
	const listed = await testS3(config, new Date(), true);
	if (!listed.ok) return listed;
	const source = s3Source("test", config);
	let href: string | null = null;
	try {
		const page = await source.list(normalizePrefix(config.prefix));
		href = page.entries.find((entry) => entry.kind === "file")?.href ?? null;
		// A library kept in folders only: the ranged read still needs one file to test against.
		const folder = page.entries.find((entry) => entry.kind === "folder");
		if (!href && folder) {
			const inner = await source.list(folder.location);
			href = inner.entries.find((entry) => entry.kind === "file")?.href ?? null;
		}
	} catch {
		return listed;
	}
	if (!href) return listed;
	try {
		const answer = await source.readBytes(href, {
			range: { offset: 0, length: 1 },
			maxBytes: 1,
		});
		if (answer.status === 206 && !answer.contentRange)
			return { ok: false, part: "cors", detail: BLOCKED_PARTS };
	} catch (err) {
		const code = err instanceof Error ? err.message : "";
		if (code === "SOURCE_UNREACHABLE") return { ok: false, part: "cors", detail: BLOCKED_PARTS };
		if (code === "SOURCE_NO_PERMISSION")
			return {
				ok: false,
				part: "permission",
				detail: "The key may list the files but not read them.",
			};
	}
	return listed;
}
