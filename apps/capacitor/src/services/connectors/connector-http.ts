import { Capacitor, registerPlugin } from "@capacitor/core";
import type { TestResult } from "./types";

/** The only methods a connector ever sends: it reads the user's storage and never changes it. */
export type ConnectorMethod = "GET" | "HEAD";

export type ConnectorRequest = {
	url: string;
	method: ConnectorMethod;
	headers: Record<string, string>;
	/**
	 * The host of a connection whose plain-http warning the user confirmed, taken
	 * from its saved address and never from the request URL: http goes only there.
	 */
	plainHttpHost: string | null;
};

export type ConnectorResponse = {
	status: number;
	body: string;
	/** The body was cut at the size cap. */
	truncated: boolean;
	headers: { contentType: string | null; contentLength: string | null; location: string | null };
};

/** `network`: no answer at all; `cors`: the browser hid the answer (web only); `refused`: never sent. */
export type ConnectorHttpErrorKind = "network" | "cors" | "refused";

export class ConnectorHttpError extends Error {
	constructor(
		readonly kind: ConnectorHttpErrorKind,
		message: string,
	) {
		super(message);
		this.name = "ConnectorHttpError";
	}
}

type NativeConnectorRequest = Omit<ConnectorRequest, "plainHttpHost"> & {
	/** Names a host registered through confirmPlainHttp; the native side never takes a host from here. */
	plainHttpGrant: string | null;
};

type ConnectorHttpPlugin = {
	confirmPlainHttp(options: { address: string }): Promise<{ plainHttpGrant: string }>;
	request(options: NativeConnectorRequest): Promise<ConnectorResponse>;
};

const native =
	Capacitor.getPlatform() === "android"
		? registerPlugin<ConnectorHttpPlugin>("ConnectorHttp")
		: null;

/** Whether a request may go to `url`: https always, plain http only to the host the user confirmed. */
export function isSchemeAllowed(url: string, plainHttpHost: string | null): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (parsed.username || parsed.password) return false;
	if (parsed.protocol === "https:") return true;
	return (
		parsed.protocol === "http:" &&
		plainHttpHost !== null &&
		parsed.hostname.toLowerCase() === plainHttpHost.toLowerCase()
	);
}

// Bodies a test reads are an XML listing or a catalog page.
const MAX_BODY_CHARS = 1_000_000;

async function webRequest(req: ConnectorRequest): Promise<ConnectorResponse> {
	let res: Response;
	try {
		res = await fetch(req.url, {
			method: req.method,
			headers: req.headers,
			credentials: "omit",
			cache: "no-store",
			redirect: "error",
		});
	} catch {
		// fetch tells a blocked CORS answer and an unreachable host apart for no one.
		throw new ConnectorHttpError("cors", "No answer the browser may read");
	}
	const text = req.method === "HEAD" ? "" : await res.text();
	return {
		status: res.status,
		body: text.slice(0, MAX_BODY_CHARS),
		truncated: text.length > MAX_BODY_CHARS,
		headers: {
			contentType: res.headers.get("content-type"),
			contentLength: res.headers.get("content-length"),
			location: res.headers.get("location"),
		},
	};
}

const grantByHost = new Map<string, string>();

async function plainHttpGrantFor(plugin: ConnectorHttpPlugin, host: string): Promise<string> {
	const key = host.toLowerCase();
	const known = grantByHost.get(key);
	if (known) return known;
	const { plainHttpGrant } = await plugin.confirmPlainHttp({ address: `http://${key}/` });
	grantByHost.set(key, plainHttpGrant);
	return plainHttpGrant;
}

export async function connectorRequest(req: ConnectorRequest): Promise<ConnectorResponse> {
	if (!isSchemeAllowed(req.url, req.plainHttpHost)) {
		throw new ConnectorHttpError("refused", "Only https addresses, or http you confirmed");
	}
	if (!native) return webRequest(req);
	try {
		const { plainHttpHost, ...rest } = req;
		const plainHttpGrant = plainHttpHost ? await plainHttpGrantFor(native, plainHttpHost) : null;
		return await native.request({ ...rest, plainHttpGrant });
	} catch (err) {
		const code = (err as { code?: string }).code;
		if (code === "REFUSED") throw new ConnectorHttpError("refused", "Request refused");
		throw new ConnectorHttpError("network", "No answer from the server");
	}
}

/** A connector follows no redirect; the test names where the server points instead. */
export function describeRedirect(res: ConnectorResponse, requestUrl: string): TestResult | null {
	if (res.status < 300 || res.status >= 400) return null;
	let target: string | null = null;
	try {
		if (res.headers.location) target = new URL(res.headers.location, requestUrl).host;
	} catch {
		target = null;
	}
	return {
		ok: false,
		part: "address",
		detail: target
			? `The server sends this address on to ${target}`
			: `The server sends this address elsewhere (${res.status})`,
	};
}

export function describeHttpError(err: unknown, host: string): TestResult {
	if (err instanceof ConnectorHttpError && err.kind === "cors") {
		return {
			ok: false,
			part: "cors",
			detail: `No readable answer from ${host}: unreachable, or its CORS rules leave this app out`,
		};
	}
	if (err instanceof ConnectorHttpError && err.kind === "refused") {
		return { ok: false, part: "address", detail: "This address may not be used" };
	}
	return { ok: false, part: "address", detail: `Could not reach ${host}` };
}
