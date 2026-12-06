import {
	basicAuth,
	checkAddress,
	describeOpdsStatus,
	OPDS_ACCEPT,
	plainHttpHostOf,
} from "@lesefluss/core/connectors";
import {
	type ConnectionRef,
	connectorRequest,
	describeHttpError,
	describeRedirect,
} from "./connector-http";
import type { OpdsConfig, TestResult } from "./types";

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

export async function testOpds(
	config: OpdsConfig,
	connection: ConnectionRef = { draft: config },
): Promise<TestResult> {
	const address = checkAddress(config.catalogUrl);
	if (!address.ok) return { ok: false, part: "address", detail: address.reason };
	const headers: Record<string, string> = {
		accept: OPDS_ACCEPT,
	};
	if (config.username) headers.authorization = basicAuth(config.username, config.password);
	try {
		const res = await connectorRequest({
			url: address.url.href,
			method: "GET",
			headers,
			plainHttpHost: plainHttpHostOf(config),
			connection,
		});
		const redirect = describeRedirect(res, address.url.href);
		if (redirect) return redirect;
		const failed = describeOpdsStatus(res.status, config);
		if (failed) return failed;
		if (!looksLikeCatalog(res.body)) {
			return {
				ok: false,
				part: "address",
				detail: "This address answers, but not with an OPDS catalog",
			};
		}
		const title = catalogTitle(res.body);
		return { ok: true, detail: title ? `Can read ${title}` : "Can read the catalog" };
	} catch (err) {
		return describeHttpError(err, address.url.host);
	}
}
