import { checkAddress, plainHttpHostOf } from "./address";
import { connectorRequest, describeHttpError, describeRedirect } from "./connector-http";
import type { OpdsConfig, TestResult } from "./types";

export function basicAuth(username: string, password: string): string {
	const bytes = new TextEncoder().encode(`${username}:${password}`);
	return `Basic ${btoa(String.fromCharCode(...bytes))}`;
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

export async function testOpds(config: OpdsConfig): Promise<TestResult> {
	const address = checkAddress(config.catalogUrl);
	if (!address.ok) return { ok: false, part: "address", detail: address.reason };
	const headers: Record<string, string> = {
		accept: "application/atom+xml, application/opds+json;q=0.9, */*;q=0.5",
	};
	if (config.username) headers.authorization = basicAuth(config.username, config.password);
	try {
		const res = await connectorRequest({
			url: address.url.href,
			method: "GET",
			headers,
			plainHttpHost: plainHttpHostOf(config),
		});
		const redirect = describeRedirect(res, address.url.href);
		if (redirect) return redirect;
		if (res.status === 401) {
			return {
				ok: false,
				part: "credentials",
				detail: config.username
					? "The name or password is wrong"
					: "This catalog needs a name and password",
			};
		}
		if (res.status === 403)
			return { ok: false, part: "permission", detail: "This account may not read the catalog" };
		if (res.status === 404)
			return { ok: false, part: "address", detail: "No catalog at this address" };
		if (res.status !== 200)
			return { ok: false, part: "response", detail: `Unexpected answer (${res.status})` };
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
