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

type NativeDownloadAnswer = {
	status: number;
	contentType: string | null;
	/** Set on a 2xx answer only. */
	path?: string | null;
	size?: number;
	body?: string;
};

type NativeBytesAnswer = {
	status: number;
	contentRange: string | null;
	/** Base64, set on a 2xx answer that was read. */
	data?: string;
	overflow?: boolean;
	body?: string;
};

type ConnectorHttpPlugin = {
	confirmPlainHttp(options: { address: string }): Promise<{ plainHttpGrant: string }>;
	request(options: NativeConnectorRequest): Promise<ConnectorResponse>;
	download(
		options: Omit<NativeConnectorRequest, "method"> & { id: string; maxBytes: number },
	): Promise<NativeDownloadAnswer>;
	readBytes(
		options: Omit<NativeConnectorRequest, "method"> & {
			rangeStart: number | null;
			rangeEnd: number | null;
			maxBytes: number;
		},
	): Promise<NativeBytesAnswer>;
	cancelDownload(options: { id: string }): Promise<void>;
	discard(options: { path: string }): Promise<void>;
	addListener(
		event: "downloadProgress",
		listener: (data: { id: string; bytes: number }) => void,
	): Promise<{ remove: () => Promise<void> }>;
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

/**
 * Whether the browser gets any answer from `url` when it need not read it: a
 * GET without credentials or headers, whose opaque answer is never looked at.
 * After a request the browser hid, true means CORS hid it, false that the host
 * did not answer. Never on Android, which has no CORS.
 */
export async function reachableIgnoringCors(url: string): Promise<boolean> {
	if (native || !isSchemeAllowed(url, null)) return false;
	try {
		await fetch(url, {
			method: "GET",
			mode: "no-cors",
			credentials: "omit",
			cache: "no-store",
			// The Fetch spec fails any no-cors request whose redirect mode is not "follow".
			redirect: "follow",
		});
		return true;
	} catch {
		return false;
	}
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

export type DownloadRequest = Omit<ConnectorRequest, "method"> & {
	/** Refused past this many bytes: by the declared length before a byte is kept, then while reading. */
	maxBytes: number;
	signal?: AbortSignal;
	onBytes?: (bytes: number) => void;
};

/** A downloaded file: a private cache path on Android, a Blob elsewhere. `discard` drops it. */
export type DownloadedFile = {
	size: number;
	contentType: string | null;
	nativePath: string | null;
	blob: Blob | null;
	discard: () => Promise<void>;
};

/** A non-2xx answer: no file was kept, only the start of the body to read the error from. */
export type DownloadFailure = { status: number; body: string };

export type DownloadAnswer = { ok: true; file: DownloadedFile } | ({ ok: false } & DownloadFailure);

const ERROR_BODY_CHARS = 64 * 1024;

/**
 * GET a file into memory or the cache. Throws `Error("FILE_TOO_LARGE")` past
 * `maxBytes`, `Error("CANCELLED")` on abort, `ConnectorHttpError` when no
 * answer came.
 */
export async function connectorDownload(req: DownloadRequest): Promise<DownloadAnswer> {
	if (!isSchemeAllowed(req.url, req.plainHttpHost)) {
		throw new ConnectorHttpError("refused", "Only https addresses, or http you confirmed");
	}
	if (req.signal?.aborted) throw new Error("CANCELLED");
	return native ? nativeDownload(native, req) : webDownload(req);
}

let downloadSeq = 0;

async function nativeDownload(
	plugin: ConnectorHttpPlugin,
	req: DownloadRequest,
): Promise<DownloadAnswer> {
	const id = `dl-${Date.now()}-${++downloadSeq}`;
	const onAbort = () => void plugin.cancelDownload({ id }).catch(() => {});
	req.signal?.addEventListener("abort", onAbort, { once: true });
	const listener = req.onBytes
		? await plugin.addListener("downloadProgress", (data) => {
				if (data.id === id) req.onBytes?.(data.bytes);
			})
		: null;
	try {
		const plainHttpGrant = req.plainHttpHost
			? await plainHttpGrantFor(plugin, req.plainHttpHost)
			: null;
		if (req.signal?.aborted) throw new Error("CANCELLED");
		const answer = await plugin.download({
			url: req.url,
			headers: req.headers,
			plainHttpGrant,
			id,
			maxBytes: req.maxBytes,
		});
		if (!answer.path) return { ok: false, status: answer.status, body: answer.body ?? "" };
		const path = answer.path;
		return {
			ok: true,
			file: {
				size: answer.size ?? 0,
				contentType: answer.contentType,
				nativePath: path,
				blob: null,
				discard: () => plugin.discard({ path }).catch(() => {}),
			},
		};
	} catch (err) {
		const code = (err as { code?: string }).code;
		if (code === "TOO_LARGE") throw new Error("FILE_TOO_LARGE");
		if (code === "CANCELLED" || req.signal?.aborted) throw new Error("CANCELLED");
		if (code === "REFUSED") throw new ConnectorHttpError("refused", "Request refused");
		throw new ConnectorHttpError("network", "No answer from the server");
	} finally {
		req.signal?.removeEventListener("abort", onAbort);
		void listener?.remove();
	}
}

async function webDownload(req: DownloadRequest): Promise<DownloadAnswer> {
	let res: Response;
	try {
		res = await fetch(req.url, {
			method: "GET",
			headers: req.headers,
			credentials: "omit",
			cache: "no-store",
			redirect: "error",
			signal: req.signal,
		});
	} catch {
		if (req.signal?.aborted) throw new Error("CANCELLED");
		throw new ConnectorHttpError("cors", "No answer the browser may read");
	}
	if (!res.ok) {
		const text = await res.text().catch(() => "");
		return { ok: false, status: res.status, body: text.slice(0, ERROR_BODY_CHARS) };
	}
	const declared = Number(res.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > req.maxBytes) {
		await res.body?.cancel().catch(() => {});
		throw new Error("FILE_TOO_LARGE");
	}
	const reader = res.body?.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (reader) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > req.maxBytes) {
				await reader.cancel().catch(() => {});
				throw new Error("FILE_TOO_LARGE");
			}
			chunks.push(value);
			req.onBytes?.(size);
		}
	} catch (err) {
		if (req.signal?.aborted) throw new Error("CANCELLED");
		if (err instanceof Error && err.message === "FILE_TOO_LARGE") throw err;
		throw new ConnectorHttpError("network", "The download broke off");
	}
	const contentType = res.headers.get("content-type");
	return {
		ok: true,
		file: {
			size,
			contentType,
			nativePath: null,
			blob: new Blob(chunks as BlobPart[], contentType ? { type: contentType } : {}),
			discard: async () => {},
		},
	};
}

export type BytesRequest = Omit<ConnectorRequest, "method"> & {
	/** Null reads the whole answer. */
	range: { offset: number; length: number } | null;
	/** Never more than this many bytes are kept; `overflow` says the answer had more. */
	maxBytes: number;
	signal?: AbortSignal;
};

/**
 * The raw answer to a GET of some bytes. A ranged request answered with 200
 * keeps no bytes: the server is sending the whole file. `body` is the start of
 * an error answer's text.
 */
export type BytesAnswer = {
	status: number;
	contentRange: string | null;
	bytes: Uint8Array;
	overflow: boolean;
	body: string;
};

/** The most bytes one read may ask for: a page of a comic, or a range a PDF reader wants. */
export const MAX_READ_BYTES = 64 * 1024 * 1024;

/**
 * GET a range of a file, or a small file whole, into memory. Throws
 * `Error("CANCELLED")` on abort and `ConnectorHttpError` when no answer came.
 * The answer is not checked here: the caller knows what it asked for.
 */
export async function connectorReadBytes(req: BytesRequest): Promise<BytesAnswer> {
	if (!isSchemeAllowed(req.url, req.plainHttpHost)) {
		throw new ConnectorHttpError("refused", "Only https addresses, or http you confirmed");
	}
	const { range } = req;
	if (
		req.maxBytes <= 0 ||
		req.maxBytes > MAX_READ_BYTES ||
		(range && (range.offset < 0 || range.length <= 0 || range.length > req.maxBytes))
	) {
		throw new ConnectorHttpError("refused", "Read refused");
	}
	if (req.signal?.aborted) throw new Error("CANCELLED");
	return native ? nativeReadBytes(native, req) : webReadBytes(req);
}

function decodeBase64(data: string): Uint8Array {
	const binary = atob(data);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

async function nativeReadBytes(
	plugin: ConnectorHttpPlugin,
	req: BytesRequest,
): Promise<BytesAnswer> {
	try {
		const plainHttpGrant = req.plainHttpHost
			? await plainHttpGrantFor(plugin, req.plainHttpHost)
			: null;
		const answer = await plugin.readBytes({
			url: req.url,
			headers: req.headers,
			plainHttpGrant,
			rangeStart: req.range ? req.range.offset : null,
			rangeEnd: req.range ? req.range.offset + req.range.length - 1 : null,
			maxBytes: req.maxBytes,
		});
		if (req.signal?.aborted) throw new Error("CANCELLED");
		return {
			status: answer.status,
			contentRange: answer.contentRange ?? null,
			bytes: answer.data ? decodeBase64(answer.data) : new Uint8Array(0),
			overflow: answer.overflow === true,
			body: answer.body ?? "",
		};
	} catch (err) {
		if (req.signal?.aborted) throw new Error("CANCELLED");
		const code = (err as { code?: string }).code;
		if (code === "REFUSED") throw new ConnectorHttpError("refused", "Request refused");
		throw new ConnectorHttpError("network", "No answer from the server");
	}
}

async function webReadBytes(req: BytesRequest): Promise<BytesAnswer> {
	const { range } = req;
	let res: Response;
	try {
		res = await fetch(req.url, {
			method: "GET",
			headers: range
				? { ...req.headers, range: `bytes=${range.offset}-${range.offset + range.length - 1}` }
				: req.headers,
			credentials: "omit",
			cache: "no-store",
			redirect: "error",
			signal: req.signal,
		});
	} catch {
		if (req.signal?.aborted) throw new Error("CANCELLED");
		throw new ConnectorHttpError("cors", "No answer the browser may read");
	}
	const contentRange = res.headers.get("content-range");
	if (!res.ok || (range && res.status === 200)) {
		let body = "";
		if (res.ok) await res.body?.cancel().catch(() => {});
		else {
			const read = await readCapped(res, ERROR_BODY_CHARS, req.signal).catch(() => null);
			body = read ? new TextDecoder().decode(read.bytes) : "";
		}
		return { status: res.status, contentRange, bytes: new Uint8Array(0), overflow: false, body };
	}
	const { bytes, overflow } = await readCapped(res, req.maxBytes, req.signal);
	return { status: res.status, contentRange, bytes, overflow, body: "" };
}

/** At most `maxBytes` of the answer's body, whatever it says of its length; `overflow` when more came. */
async function readCapped(res: Response, maxBytes: number, signal?: AbortSignal) {
	const reader = res.body?.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	let overflow = false;
	try {
		while (reader) {
			const { done, value } = await reader.read();
			if (done) break;
			if (size + value.byteLength > maxBytes) {
				chunks.push(value.subarray(0, maxBytes - size));
				size = maxBytes;
				overflow = true;
				await reader.cancel().catch(() => {});
				break;
			}
			chunks.push(value);
			size += value.byteLength;
		}
	} catch {
		if (signal?.aborted) throw new Error("CANCELLED");
		throw new ConnectorHttpError("network", "The read broke off");
	}
	const bytes = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.byteLength;
	}
	return { bytes, overflow };
}
