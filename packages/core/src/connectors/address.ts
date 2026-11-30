import type { ConnectorConfig } from "./config";

export type AddressCheck =
	| { ok: true; url: URL; plainHttp: boolean }
	| { ok: false; reason: string };

/**
 * An address the user typed for a connection: http(s) only, and never with a
 * name or password in it, which would then live in every place the address
 * goes. The fields hold those.
 */
export function checkAddress(raw: string): AddressCheck {
	const text = raw.trim();
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return { ok: false, reason: "Enter a full address, starting with https://" };
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		return { ok: false, reason: "Only https:// (or http://) addresses" };
	}
	if (url.username || url.password) {
		return { ok: false, reason: "Leave the name and password out of the address; use the fields" };
	}
	if (url.hash) return { ok: false, reason: "Leave out the # part of the address" };
	return { ok: true, url, plainHttp: url.protocol === "http:" };
}

/** What other devices see of an address: host and port, nothing else. */
export function displayHostOf(url: URL): string {
	return url.host.toLowerCase();
}

/**
 * The host a confirmed plain-http connection may be sent to, from its saved
 * address alone; null when the user has not confirmed http for it.
 */
export function plainHttpHostOf(config: ConnectorConfig): string | null {
	if (!config.plainHttpConfirmed) return null;
	const address = checkAddress(config.kind === "s3" ? config.endpoint : config.catalogUrl);
	if (!address.ok || !address.plainHttp) return null;
	const host = address.url.hostname;
	return config.kind === "s3" && !config.pathStyle ? `${config.bucket}.${host}` : host;
}
