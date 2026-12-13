import {
	basicAuth,
	type ConnectorConfig,
	EMPTY_PAYLOAD_SHA256,
	isS3PathStyle,
	MAX_READ_BYTES,
	MAX_TEXT_BYTES,
	normalizePrefix,
	plainHttpHostOf,
	signV4,
} from "../../../../packages/core/src/connectors";
import { PAGE_FILE_CAPS } from "../../../../packages/core/src/page-files";
import type { ConnectorHead, ConnectorOpen } from "../shared/ipc-contract";
import { E_CONNECTOR_REFUSED, parseConnectorConfig } from "./connector-store";
import { E_KEY_TEST_LIMIT, type KeyTestBudget } from "./key-test-budget";

export const E_CONNECTOR_NETWORK = "E_CONNECTOR_NETWORK";

const STREAM_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A browsing page reads a few at once; more open at one time would be a runaway page. */
const MAX_STREAMS_PER_PAGE = 16;
const ANSWER_TIMEOUT_MS = 30_000;
const IDLE_TIMEOUT_MS = 60_000;
const READ_BATCH_BYTES = 1024 * 1024;
const MAX_ACCEPT_LENGTH = 256;
/** An error answer names its cause in the body, which a small ranged read would otherwise cut off. */
const ERROR_BODY_BYTES = 64 * 1024;

/** The most bytes each kind may ask for: one past the cap the page reads to, so it sees a longer answer. */
const CEILING = {
	text: MAX_TEXT_BYTES,
	bytes: MAX_READ_BYTES + 1,
	file: Math.max(...Object.values(PAGE_FILE_CAPS)) + 1,
} as const;

const S3_LIST_PARAMS = new Set([
	"list-type",
	"delimiter",
	"max-keys",
	"prefix",
	"continuation-token",
]);

function hasDotSegment(key: string): boolean {
	return key.split("/").some((segment) => segment === "." || segment === "..");
}

function decodedKey(encoded: string): string | null {
	try {
		return encoded
			.split("/")
			.map((segment) => decodeURIComponent(segment))
			.join("/");
	} catch {
		return null;
	}
}

export function schemeAllowed(url: URL, config: ConnectorConfig): boolean {
	if (url.protocol === "https:") return true;
	return url.protocol === "http:" && plainHttpHostOf(config) === url.hostname;
}

function s3UrlAllowed(url: URL, config: Extract<ConnectorConfig, { kind: "s3" }>): boolean {
	const endpoint = new URL(config.endpoint.trim());
	if (url.protocol !== endpoint.protocol) return false;
	const pathStyle = isS3PathStyle(config);
	const host = pathStyle ? endpoint.host : `${config.bucket}.${endpoint.host}`;
	if (url.host !== host.toLowerCase()) return false;
	const base = pathStyle ? `/${config.bucket}` : "";
	const root = normalizePrefix(config.prefix);
	if (url.pathname === base || url.pathname === `${base}/`) {
		if (url.searchParams.get("list-type") !== "2") return false;
		const names = [...url.searchParams.keys()];
		// A server that keeps the last of two `prefix` values would list outside the folder.
		if (new Set(names).size !== names.length) return false;
		for (const name of names) if (!S3_LIST_PARAMS.has(name)) return false;
		const prefix = url.searchParams.get("prefix") ?? "";
		return prefix.startsWith(root) && !hasDotSegment(prefix);
	}
	if (url.search || !url.pathname.startsWith(`${base}/`)) return false;
	const key = decodedKey(url.pathname.slice(base.length + 1));
	return !!key?.startsWith(root) && key.length > root.length && !hasDotSegment(key);
}

/**
 * Whether main sends this URL with this connection's keys: only to the
 * connection's own host, and for S3 only into its bucket and folder. The page
 * builds the URLs, but a page that was taken over gets nothing else signed.
 */
export function urlAllowed(raw: string, config: ConnectorConfig): URL | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.username || url.password || url.hash || !schemeAllowed(url, config)) return null;
	if (isLinkLocal(url.hostname)) return null;
	if (config.kind === "s3") return s3UrlAllowed(url, config) ? url : null;
	const catalog = new URL(config.catalogUrl.trim());
	return url.origin === catalog.origin ? url : null;
}

/** Cloud metadata services live here; no storage or catalog does. */
export function isLinkLocal(hostname: string): boolean {
	return isLinkLocalAddress(hostname.replace(/^\[(.*)\]$/, "$1"));
}

/** An address as `dns.lookup` gives it: link-local, or AWS's IPv6 metadata service. */
export function isLinkLocalAddress(address: string): boolean {
	const ip = address.toLowerCase();
	return (
		/^169\.254\./.test(ip) ||
		/^fe[89ab][0-9a-f]:/.test(ip) ||
		/^::ffff:169\.254\./.test(ip) ||
		/^::ffff:a9fe:/.test(ip) ||
		/^fd00:ec2::254$/.test(ip)
	);
}

export const IP_LITERAL = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/i;

/** Every address the host resolves to; a name that leads to link-local is refused. */
export type HostLookup = (hostname: string) => Promise<string[]>;

/**
 * Test connection runs before anything is saved, on the address the user typed.
 * It gets exactly the one request the test sends. The page picks that address,
 * so this limits a draft to one GET, not to a host: it reaches no more than
 * `connectors:save` with the same config would.
 */
export function draftUrlAllowed(raw: string, config: ConnectorConfig): URL | null {
	const url = urlAllowed(raw, config);
	if (!url) return null;
	if (config.kind === "opds")
		return url.href === new URL(config.catalogUrl.trim()).href ? url : null;
	const { searchParams } = url;
	const root = normalizePrefix(config.prefix);
	const names = [...searchParams.keys()].sort().join(",");
	const expected = root ? "list-type,max-keys,prefix" : "list-type,max-keys";
	const exact = names === expected && searchParams.get("max-keys") === "1";
	return exact && (searchParams.get("prefix") ?? "") === root ? url : null;
}

type Call = Omit<ConnectorOpen, "connection" | "stream"> & {
	stream: string;
	connection: { id: string } | { draft: ConnectorConfig };
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

function isRange(value: unknown): value is { offset: number; length: number } {
	if (!isPlainObject(value)) return false;
	const { offset, length } = value;
	return (
		Number.isSafeInteger(offset) &&
		(offset as number) >= 0 &&
		Number.isSafeInteger(length) &&
		(length as number) >= 1 &&
		(length as number) <= MAX_READ_BYTES &&
		Number.isSafeInteger((offset as number) + (length as number))
	);
}

/** Every field the page sends, checked; anything off is refused before a config is read. */
export function parseOpen(value: unknown): Call | null {
	if (!isPlainObject(value)) return null;
	const { stream, connection, url, method, kind, accept, range, maxBytes } = value;
	if (typeof stream !== "string" || !STREAM_ID.test(stream)) return null;
	if (typeof url !== "string" || url.length > 8192) return null;
	if (method !== "GET" && method !== "HEAD") return null;
	if (kind !== "text" && kind !== "bytes" && kind !== "file") return null;
	if (method === "HEAD" && kind !== "text") return null;
	if (
		accept !== null &&
		(typeof accept !== "string" || accept.length > MAX_ACCEPT_LENGTH || !/^[ -~]*$/.test(accept))
	)
		return null;
	if (range !== null && (kind !== "bytes" || !isRange(range))) return null;
	if (
		!Number.isSafeInteger(maxBytes) ||
		(maxBytes as number) < 1 ||
		(maxBytes as number) > CEILING[kind]
	)
		return null;
	if (!isPlainObject(connection)) return null;
	let ref: Call["connection"];
	if ("id" in connection && typeof connection.id === "string") ref = { id: connection.id };
	else if ("draft" in connection) {
		// A test, before the connection is saved: one listing or catalog page, nothing more.
		if (kind !== "text" || method !== "GET") return null;
		const draft = parseConnectorConfig(connection.draft);
		if (!draft) return null;
		ref = { draft };
	} else return null;
	return {
		stream,
		connection: ref,
		url,
		method,
		kind,
		accept,
		range: range as Call["range"],
		maxBytes: maxBytes as number,
	};
}

async function headersFor(call: Call, url: URL, config: ConnectorConfig, now: Date) {
	const headers: Record<string, string> = {};
	if (call.accept) headers.accept = call.accept;
	// A byte count must be of the bytes stored, not of a compressed answer.
	if (call.kind !== "text") headers["accept-encoding"] = "identity";
	if (config.kind === "s3") {
		Object.assign(
			headers,
			await signV4(
				call.method,
				url.href,
				{ "x-amz-content-sha256": EMPTY_PAYLOAD_SHA256 },
				{
					accessKeyId: config.accessKeyId.trim(),
					secretAccessKey: config.secretAccessKey,
					region: config.region,
					service: "s3",
				},
				now,
			),
		);
	} else if (config.username) {
		headers.authorization = basicAuth(config.username, config.password);
	}
	if (call.range)
		headers.range = `bytes=${call.range.offset}-${call.range.offset + call.range.length - 1}`;
	return headers;
}

/**
 * S3 echoes the signing input in a SignatureDoesNotMatch answer, the access
 * key id among it, which the page never holds on the desktop. Code and
 * Message stay: they are how the page tells keys from permission.
 */
const SIGNING_TAGS =
	"AWSAccessKeyId|StringToSign|StringToSignBytes|CanonicalRequest|CanonicalRequestBytes|SignatureProvided";
const SIGNING_ECHO = new RegExp(`<(${SIGNING_TAGS})>[\\s\\S]*?<\\/\\1>`, "g");
// A body cut at the size cap can end inside an echo that never closes.
const CUT_SIGNING_ECHO = new RegExp(`<(${SIGNING_TAGS})>[\\s\\S]*$`);

export function scrubErrorBody(bytes: Uint8Array): Uint8Array {
	const text = new TextDecoder().decode(bytes);
	const scrubbed = text.replace(SIGNING_ECHO, "").replace(CUT_SIGNING_ECHO, "");
	return scrubbed === text ? bytes : new TextEncoder().encode(scrubbed);
}

async function scrubbedErrorBody(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	read: () => Promise<ReadableStreamReadResult<Uint8Array>>,
): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	let size = 0;
	while (size < ERROR_BODY_BYTES) {
		const { done, value } = await read();
		if (done) break;
		parts.push(value);
		size += value.byteLength;
	}
	void reader.cancel().catch(() => {});
	const whole = new Uint8Array(size);
	let at = 0;
	for (const part of parts) {
		whole.set(part, at);
		at += part.byteLength;
	}
	return scrubErrorBody(whole.subarray(0, ERROR_BODY_BYTES));
}

type OpenStream = {
	owner: number;
	abort: AbortController;
	reader: ReadableStreamDefaultReader<Uint8Array> | null;
	left: number;
	/** The body is read to its end or to the bytes asked for; the next read answers null. */
	ended: boolean;
};

export type ConnectorHttpDeps = {
	config(id: string): Promise<ConnectorConfig | null>;
	fetch: typeof fetch;
	/**
	 * Checked before each request, so a name that points at a metadata service is
	 * refused as such. A DNS answer that changes before the connection is made is
	 * `fetch`'s to refuse (`createCheckedFetch`).
	 */
	lookup: HostLookup;
	now?: () => Date;
	/** Taken by each draft open, the page's Test connection; unset for main's own key tests, which take it themselves. */
	draftTests?: KeyTestBudget;
	/** Ids the page saved keys under and has not opened since: their first open is a key test too. */
	untestedIds?: Set<string>;
};

/**
 * The desktop's requests to the user's storage (LESE-126.9). Every error is a
 * bare code: a URL, a key or a server's answer never leaves in a message.
 */
export function createConnectorHttp({
	config,
	fetch,
	lookup,
	now = () => new Date(),
	draftTests,
	untestedIds,
}: ConnectorHttpDeps) {
	const streams = new Map<string, OpenStream>();
	const keyOf = (owner: number, stream: string) => `${owner}:${stream}`;
	const countOf = (owner: number) =>
		[...streams.values()].filter((open) => open.owner === owner).length;

	function close(key: string) {
		const open = streams.get(key);
		if (!open) return;
		streams.delete(key);
		open.abort.abort();
		void open.reader?.cancel().catch(() => {});
	}

	async function withTimeout<T>(open: OpenStream, ms: number, work: Promise<T>): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				open.abort.abort();
				reject(new Error(E_CONNECTOR_NETWORK));
			}, ms);
		});
		try {
			return await Promise.race([work, timeout]);
		} finally {
			clearTimeout(timer);
		}
	}

	async function refuseLinkLocalName(open: OpenStream, url: URL) {
		if (IP_LITERAL.test(url.hostname)) return;
		let addresses: string[];
		try {
			addresses = await withTimeout(open, ANSWER_TIMEOUT_MS, lookup(url.hostname));
		} catch {
			throw new Error(E_CONNECTOR_NETWORK);
		}
		if (addresses.some(isLinkLocalAddress)) throw new Error(E_CONNECTOR_REFUSED);
	}

	async function resolve(call: Call): Promise<ConnectorConfig> {
		if ("draft" in call.connection) return call.connection.draft;
		const saved = await config(call.connection.id);
		if (!saved) throw new Error(E_CONNECTOR_REFUSED);
		return saved;
	}

	return {
		async open(owner: number, value: unknown): Promise<ConnectorHead> {
			const call = parseOpen(value);
			if (!call) throw new Error(E_CONNECTOR_REFUSED);
			const key = keyOf(owner, call.stream);
			if (streams.has(key) || countOf(owner) >= MAX_STREAMS_PER_PAGE)
				throw new Error(E_CONNECTOR_REFUSED);
			const untestedId =
				"id" in call.connection && untestedIds?.has(call.connection.id) ? call.connection.id : null;
			if (("draft" in call.connection || untestedId) && draftTests && !draftTests.take())
				throw new Error(E_KEY_TEST_LIMIT);
			if (untestedId) untestedIds?.delete(untestedId);
			const open: OpenStream = {
				owner,
				abort: new AbortController(),
				reader: null,
				left: call.maxBytes,
				ended: false,
			};
			streams.set(key, open);
			try {
				const conf = await resolve(call);
				const url =
					"draft" in call.connection ? draftUrlAllowed(call.url, conf) : urlAllowed(call.url, conf);
				if (!url) throw new Error(E_CONNECTOR_REFUSED);
				await refuseLinkLocalName(open, url);
				const headers = await headersFor(call, url, conf, now());
				let res: Response;
				try {
					res = await withTimeout(
						open,
						ANSWER_TIMEOUT_MS,
						fetch(url.href, {
							method: call.method,
							headers,
							redirect: "manual",
							credentials: "omit",
							cache: "no-store",
							signal: open.abort.signal,
						}),
					);
				} catch {
					throw new Error(E_CONNECTOR_NETWORK);
				}
				if (streams.get(key) !== open) {
					void res.body?.cancel().catch(() => {});
					throw new Error(E_CONNECTOR_NETWORK);
				}
				const body = call.method === "HEAD" ? null : res.body;
				let errorLength: string | null = null;
				if (body && !res.ok) {
					const reader = body.getReader();
					const scrubbed = await scrubbedErrorBody(reader, () =>
						withTimeout(open, IDLE_TIMEOUT_MS, reader.read()),
					);
					errorLength = String(scrubbed.byteLength);
					open.reader = new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(scrubbed);
							controller.close();
						},
					}).getReader();
					open.left = Math.max(open.left, ERROR_BODY_BYTES);
				} else if (body) {
					open.reader = body.getReader();
				} else {
					void res.body?.cancel().catch(() => {});
					close(key);
				}
				return {
					status: res.status,
					contentType: res.headers.get("content-type"),
					contentLength: errorLength ?? res.headers.get("content-length"),
					contentRange: res.headers.get("content-range"),
					location: res.headers.get("location"),
					hasBody: body !== null,
				};
			} catch (err) {
				close(key);
				throw err instanceof Error &&
					(err.message === E_CONNECTOR_REFUSED || err.message === E_CONNECTOR_NETWORK)
					? err
					: new Error(E_CONNECTOR_NETWORK);
			}
		},

		/** Up to a batch of the body, never past the bytes asked for; null at its end. */
		async read(owner: number, stream: unknown): Promise<Uint8Array | null> {
			if (typeof stream !== "string" || !STREAM_ID.test(stream))
				throw new Error(E_CONNECTOR_REFUSED);
			const key = keyOf(owner, stream);
			const open = streams.get(key);
			if (!open?.reader) throw new Error(E_CONNECTOR_REFUSED);
			if (open.ended) {
				streams.delete(key);
				return null;
			}
			const reader = open.reader;
			const parts: Uint8Array[] = [];
			let size = 0;
			try {
				while (size < READ_BATCH_BYTES && open.left > 0) {
					const { done, value } = await withTimeout(open, IDLE_TIMEOUT_MS, reader.read());
					if (done) {
						open.ended = true;
						break;
					}
					const part = value.byteLength > open.left ? value.subarray(0, open.left) : value;
					open.left -= part.byteLength;
					parts.push(part);
					size += part.byteLength;
				}
			} catch {
				close(key);
				throw new Error(E_CONNECTOR_NETWORK);
			}
			if (size === 0) {
				close(key);
				return null;
			}
			if (open.left === 0 && !open.ended) {
				// The page asked for one byte past its cap, so it can tell this answer was longer.
				open.ended = true;
				open.abort.abort();
				void reader.cancel().catch(() => {});
			}
			const out = new Uint8Array(size);
			let at = 0;
			for (const part of parts) {
				out.set(part, at);
				at += part.byteLength;
			}
			return out;
		},

		cancel(owner: number, stream: unknown): void {
			if (typeof stream === "string") close(keyOf(owner, stream));
		},

		/** When a page goes away, so do its requests. */
		drop(owner: number): void {
			for (const [key, open] of streams) if (open.owner === owner) close(key);
		},

		openCount: () => streams.size,
	};
}

export type ConnectorHttp = ReturnType<typeof createConnectorHttp>;
