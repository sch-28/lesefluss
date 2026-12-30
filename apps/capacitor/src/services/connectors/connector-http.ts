import { Capacitor, registerPlugin } from "@capacitor/core";
import {
	MAX_BODY_CHARS,
	MAX_READ_BYTES,
	MAX_TEXT_BYTES,
	type S3WriteRequest,
} from "@lesefluss/core/connectors";
import { type DesktopConnectors, getDesktopBridge } from "../desktop";
import type { ConnectorConfig, TestResult } from "./types";

/** The only methods a connector reads with; writes go through connector-write.ts alone. */
export type ConnectorMethod = "GET" | "HEAD";

/**
 * The saved connection a request is for, or the draft a test runs on. Only the
 * desktop shell reads it: it signs the request with that connection's keys,
 * which the page never holds there.
 */
export type ConnectionRef = { id: string } | { draft: ConnectorConfig };

export type ConnectorRequest = {
	connection: ConnectionRef;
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

/** `network`: no answer at all; `cors`: the browser hid the answer (web only); `refused`: never sent; `limited`: the desktop's key tests for the minute are used up. */
export type ConnectorHttpErrorKind = "network" | "cors" | "refused" | "limited";

export class ConnectorHttpError extends Error {
	constructor(
		readonly kind: ConnectorHttpErrorKind,
		message: string,
	) {
		super(message);
		this.name = "ConnectorHttpError";
	}
}

type NativeConnectorRequest = Omit<ConnectorRequest, "plainHttpHost" | "connection"> & {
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

type NativeHashAnswer = {
	status: number;
	contentRange: string | null;
	sha256?: string;
	bytesRead?: number;
	overflow?: boolean;
	body?: string;
};

/** One S3 write op as the app built and signed it; the body is the op's XML, a few bytes, or a range of a file in the app's storage. */
export type NativeWriteRequest = {
	url: string;
	method: S3WriteRequest["method"];
	headers: Record<string, string>;
	plainHttpGrant: string | null;
	bodyText?: string;
	bodyBase64?: string;
	filePath?: string;
	offset?: number;
	length?: number;
};

export type ConnectorHttpPlugin = {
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
	write(
		options: NativeWriteRequest,
	): Promise<{ status: number; etag: string | null; body: string }>;
	hashFile(
		options: Omit<NativeConnectorRequest, "method"> & {
			id: string;
			total: number;
			progress: boolean;
		},
	): Promise<NativeHashAnswer>;
	cancelDownload(options: { id: string }): Promise<void>;
	cancelHash(options: { id: string }): Promise<void>;
	discard(options: { path: string }): Promise<void>;
	addListener(
		event: "downloadProgress" | "hashProgress",
		listener: (data: { id: string; bytes: number }) => void,
	): Promise<{ remove: () => Promise<void> }>;
};

export const native =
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

type Exchange = {
	method: ConnectorMethod;
	kind: "text" | "bytes" | "file";
	range: { offset: number; length: number } | null;
	maxBytes: number;
	signal?: AbortSignal;
};

type Fetcher = (
	req: Pick<ConnectorRequest, "url" | "headers" | "connection">,
	exchange: Exchange,
) => Promise<Response>;

async function browserFetch(
	req: Pick<ConnectorRequest, "url" | "headers">,
	{ method, range, signal }: Exchange,
) {
	try {
		return await fetch(req.url, {
			method,
			headers: range
				? { ...req.headers, range: `bytes=${range.offset}-${range.offset + range.length - 1}` }
				: req.headers,
			credentials: "omit",
			cache: "no-store",
			redirect: "error",
			signal,
		});
	} catch {
		if (signal?.aborted) throw new Error("CANCELLED");
		// fetch tells a blocked CORS answer and an unreachable host apart for no one.
		throw new ConnectorHttpError("cors", "No answer the browser may read");
	}
}

const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);

export function shellError(err: unknown, signal?: AbortSignal): Error {
	if (signal?.aborted) return new Error("CANCELLED");
	// An error crosses IPC as "Error invoking remote method '…': Error: E_CONNECTOR_REFUSED".
	if (err instanceof Error && err.message.includes("E_CONNECTOR_REFUSED"))
		return new ConnectorHttpError("refused", "Request refused");
	if (err instanceof Error && err.message.includes(KEY_TEST_LIMIT))
		return new ConnectorHttpError("limited", "Too many key tests");
	return new ConnectorHttpError("network", "No answer from the server");
}

let streamSeq = 0;

/**
 * The desktop shell's answer as a Response, so the browser's reading code reads
 * it too. The body is pulled a chunk at a time: main reads on only when asked.
 */
function shellFetcher(shell: DesktopConnectors): Fetcher {
	return async (req, { method, kind, range, maxBytes, signal }) => {
		const stream = `cx-${Date.now()}-${++streamSeq}`;
		const cancel = () => void shell.cancel(stream).catch(() => {});
		signal?.addEventListener("abort", cancel, { once: true });
		const done = () => signal?.removeEventListener("abort", cancel);
		let head: Awaited<ReturnType<DesktopConnectors["open"]>>;
		try {
			head = await shell.open({
				stream,
				connection: req.connection,
				url: req.url,
				method,
				kind,
				accept: req.headers.accept ?? null,
				range,
				maxBytes,
			});
		} catch (err) {
			done();
			throw shellError(err, signal);
		}
		const headers = new Headers();
		if (head.contentType) headers.set("content-type", head.contentType);
		if (head.contentLength) headers.set("content-length", head.contentLength);
		if (head.contentRange) headers.set("content-range", head.contentRange);
		if (head.location) headers.set("location", head.location);
		if (!head.hasBody || NULL_BODY_STATUS.has(head.status)) {
			done();
			if (head.hasBody) cancel();
			return new Response(null, { status: head.status, headers });
		}
		const body = new ReadableStream<Uint8Array>(
			{
				async pull(controller) {
					let chunk: Uint8Array | null;
					try {
						chunk = await shell.read(stream);
					} catch (err) {
						done();
						controller.error(shellError(err, signal));
						return;
					}
					if (chunk) controller.enqueue(chunk);
					else {
						done();
						controller.close();
					}
				},
				cancel() {
					done();
					cancel();
				},
			},
			{ highWaterMark: 0 },
		);
		return new Response(body, { status: head.status, headers });
	};
}

/** Android has its own plugin; the desktop shell and the browser both answer with a Response. */
function fetcher(): Fetcher {
	const shell = getDesktopBridge()?.connectors;
	return shell ? shellFetcher(shell) : browserFetch;
}

async function fetchRequest(fetch: Fetcher, req: ConnectorRequest): Promise<ConnectorResponse> {
	const res = await fetch(req, {
		method: req.method,
		kind: "text",
		range: null,
		maxBytes: MAX_TEXT_BYTES,
	});
	const { bytes, overflow } =
		req.method === "HEAD"
			? { bytes: new Uint8Array(0), overflow: false }
			: await readCapped(res, MAX_TEXT_BYTES);
	const text = new TextDecoder().decode(bytes);
	return {
		status: res.status,
		body: text.slice(0, MAX_BODY_CHARS),
		truncated: overflow || text.length > MAX_BODY_CHARS,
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
	if (native || getDesktopBridge() || !isSchemeAllowed(url, null)) return false;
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

export async function plainHttpGrantFor(
	plugin: ConnectorHttpPlugin,
	host: string,
): Promise<string> {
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
	if (!native) return fetchRequest(fetcher(), req);
	try {
		const { plainHttpHost, connection: _, ...rest } = req;
		const plainHttpGrant = plainHttpHost ? await plainHttpGrantFor(native, plainHttpHost) : null;
		return await native.request({ ...rest, plainHttpGrant });
	} catch (err) {
		const code = (err as { code?: string }).code;
		if (code === "REFUSED") throw new ConnectorHttpError("refused", "Request refused");
		throw new ConnectorHttpError("network", "No answer from the server");
	}
}

/** The desktop's error when its shared budget of key tests is used up for the minute. */
export const KEY_TEST_LIMIT = "E_KEY_TEST_LIMIT";

export const KEY_TEST_LIMITED: TestResult = {
	ok: false,
	part: "limit",
	detail: "Too many tries. Wait a moment, then test again.",
};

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
	if (err instanceof ConnectorHttpError && err.kind === "limited") return KEY_TEST_LIMITED;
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
	return native ? nativeDownload(native, req) : fetchDownload(fetcher(), req);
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

const BLOB_PART_BYTES = 32 * 1024 * 1024;

async function fetchDownload(fetch: Fetcher, req: DownloadRequest): Promise<DownloadAnswer> {
	const res = await fetch(req, {
		method: "GET",
		kind: "file",
		range: null,
		// One byte past the cap, so a longer file is seen to be too large.
		maxBytes: req.maxBytes + 1,
		signal: req.signal,
	});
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
	const parts: Blob[] = [];
	let chunks: Uint8Array[] = [];
	let pending = 0;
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
			pending += value.byteLength;
			// The desktop takes comics up to 1.5 GB this way; a Blob part can leave the page's heap, a chunk array cannot.
			if (pending >= BLOB_PART_BYTES) {
				parts.push(new Blob(chunks as BlobPart[]));
				chunks = [];
				pending = 0;
			}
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
			blob: new Blob(
				[...parts, ...(chunks as BlobPart[])],
				contentType ? { type: contentType } : {},
			),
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
	return native ? nativeReadBytes(native, req) : fetchReadBytes(fetcher(), req);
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

export type HashRequest = Omit<ConnectorRequest, "method"> & {
	/** The file's size: bytes 0 to total-1 are asked for in one ranged GET. */
	total: number;
	signal?: AbortSignal;
	onBytes?: (bytes: number) => void;
};

/**
 * The answer to a ranged GET of a whole file that was hashed as it came. Only
 * a 206 was read: it carries `sha256`, `bytesRead` and `overflow` (more came
 * than asked for). `body` is the start of an error answer's text.
 */
export type HashAnswer = {
	status: number;
	contentRange: string | null;
	sha256: string | null;
	bytesRead: number;
	overflow: boolean;
	body: string;
};

/** Mirrors the native cap, above the largest file the app fingerprints. */
const MAX_HASH_BYTES = 2 * 1024 ** 3;

/** Whether files are hashed where they are read (Android), so none of their bytes cross into the page. */
export const hashesNatively = native !== null;

/**
 * SHA-256 of a whole file, hashed natively as it streams in. Throws
 * `Error("CANCELLED")` on abort, which also stops the native read, and
 * `ConnectorHttpError` when no answer came. Android only.
 */
export async function connectorHashFile(req: HashRequest): Promise<HashAnswer> {
	if (!native) throw new ConnectorHttpError("refused", "Hashing needs the Android app");
	if (!isSchemeAllowed(req.url, req.plainHttpHost)) {
		throw new ConnectorHttpError("refused", "Only https addresses, or http you confirmed");
	}
	if (!Number.isSafeInteger(req.total) || req.total <= 0 || req.total > MAX_HASH_BYTES) {
		throw new ConnectorHttpError("refused", "Read refused");
	}
	if (req.signal?.aborted) throw new Error("CANCELLED");
	return nativeHashFile(native, req);
}

let hashSeq = 0;

async function nativeHashFile(plugin: ConnectorHttpPlugin, req: HashRequest): Promise<HashAnswer> {
	const id = `hash-${Date.now()}-${++hashSeq}`;
	const onAbort = () => void plugin.cancelHash({ id }).catch(() => {});
	req.signal?.addEventListener("abort", onAbort, { once: true });
	const listener = req.onBytes
		? await plugin.addListener("hashProgress", (data) => {
				if (data.id === id) req.onBytes?.(data.bytes);
			})
		: null;
	try {
		const plainHttpGrant = req.plainHttpHost
			? await plainHttpGrantFor(plugin, req.plainHttpHost)
			: null;
		if (req.signal?.aborted) throw new Error("CANCELLED");
		const answer = await plugin.hashFile({
			url: req.url,
			headers: req.headers,
			plainHttpGrant,
			id,
			total: req.total,
			progress: !!req.onBytes,
		});
		if (req.signal?.aborted) throw new Error("CANCELLED");
		return {
			status: answer.status,
			contentRange: answer.contentRange ?? null,
			sha256: answer.sha256 ?? null,
			bytesRead: answer.bytesRead ?? 0,
			overflow: answer.overflow === true,
			body: answer.body ?? "",
		};
	} catch (err) {
		const code = (err as { code?: string }).code;
		if (code === "CANCELLED" || req.signal?.aborted) throw new Error("CANCELLED");
		if (code === "REFUSED") throw new ConnectorHttpError("refused", "Request refused");
		throw new ConnectorHttpError("network", "No answer from the server");
	} finally {
		req.signal?.removeEventListener("abort", onAbort);
		void listener?.remove();
	}
}

async function fetchReadBytes(fetch: Fetcher, req: BytesRequest): Promise<BytesAnswer> {
	const { range } = req;
	const res = await fetch(req, {
		method: "GET",
		kind: "bytes",
		range,
		// One byte past the cap, so `overflow` still tells a longer answer apart.
		maxBytes: req.maxBytes + 1,
		signal: req.signal,
	});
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
