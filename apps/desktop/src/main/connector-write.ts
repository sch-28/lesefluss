import {
	type ConnectorConfig,
	MAX_WRITE_BYTES,
	s3WriteRequest,
	signS3Write,
} from "../../../../packages/core/src/connectors";
import type { ConnectorWriteAnswer } from "../shared/ipc-contract";
import {
	E_CONNECTOR_NETWORK,
	type HostLookup,
	IP_LITERAL,
	isLinkLocal,
	isLinkLocalAddress,
	schemeAllowed,
	scrubErrorBody,
} from "./connector-http";
import { E_CONNECTOR_REFUSED } from "./connector-store";
import { E_KEY_TEST_LIMIT, type KeyTestBudget } from "./key-test-budget";
import { isStoredName } from "./originals-store";

/** A 64 MB part over a slow uplink; an answer that takes longer than this is a dead connection. */
const WRITE_TIMEOUT_MS = 10 * 60_000;
const LOOKUP_TIMEOUT_MS = 30_000;
/** The answers a write gets are small XML: an upload id, or an error naming its cause. */
const ANSWER_BODY_BYTES = 64 * 1024;
/** Uploads of one page at a time; more would be a runaway page holding 64 MB each. */
const MAX_WRITES_PER_PAGE = 4;

type OriginalRange = { name: string; offset: number; length: number };
type WriteCall = { id: string; op: unknown; body: Uint8Array | OriginalRange | null };

const isRangeNumber = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** A range of a stored original, so a file larger than one IPC message is never copied through the page. */
function parseOriginalRange(value: unknown): OriginalRange | null {
	if (!isPlainObject(value)) return null;
	const { name, offset, length } = value;
	if (!isStoredName(name) || !isRangeNumber(offset) || !isRangeNumber(length)) return null;
	if (length > MAX_WRITE_BYTES) return null;
	return { name, offset, length };
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

/** The page's fields, checked; the op itself is checked against the connection once its config is read. */
export function parseWrite(value: unknown): WriteCall | null {
	if (!isPlainObject(value)) return null;
	const { connection, op, body } = value;
	if (!isPlainObject(connection) || typeof connection.id !== "string") return null;
	if (body === null || body === undefined) return { id: connection.id, op, body: null };
	if (body instanceof Uint8Array) {
		return body.byteLength > MAX_WRITE_BYTES ? null : { id: connection.id, op, body };
	}
	const range = isPlainObject(body) ? parseOriginalRange(body.original) : null;
	return range ? { id: connection.id, op, body: range } : null;
}

async function readCapped(res: Response): Promise<Uint8Array> {
	const reader = res.body?.getReader();
	if (!reader) return new Uint8Array();
	const parts: Uint8Array[] = [];
	let size = 0;
	while (size < ANSWER_BODY_BYTES) {
		const { done, value } = await reader.read();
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
	return whole.subarray(0, ANSWER_BODY_BYTES);
}

export type ConnectorWriteDeps = {
	config(id: string): Promise<ConnectorConfig | null>;
	isShared(id: string): Promise<boolean>;
	/** Exactly `length` bytes of a stored original, or a throw. */
	readOriginal(name: string, offset: number, length: number): Promise<Uint8Array>;
	fetch: typeof fetch;
	lookup: HostLookup;
	now?: () => Date;
	draftTests?: KeyTestBudget;
	untestedIds?: Set<string>;
};

/**
 * The desktop's writes to the user's storage (LESE-397.1): only the S3 op
 * list, built and signed here from a saved connection's own bucket and
 * folder. The page names an op, never a URL or a method.
 */
export function createConnectorWrite({
	config,
	isShared,
	readOriginal,
	fetch,
	lookup,
	now = () => new Date(),
	draftTests,
	untestedIds,
}: ConnectorWriteDeps) {
	const running = new Map<number, number>();

	async function refuseLinkLocalName(hostname: string) {
		if (IP_LITERAL.test(hostname)) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let addresses: string[];
		try {
			addresses = await Promise.race([
				lookup(hostname),
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Error(E_CONNECTOR_NETWORK)), LOOKUP_TIMEOUT_MS);
				}),
			]);
		} catch {
			throw new Error(E_CONNECTOR_NETWORK);
		} finally {
			clearTimeout(timer);
		}
		if (addresses.some(isLinkLocalAddress)) throw new Error(E_CONNECTOR_REFUSED);
	}

	async function send(call: WriteCall): Promise<ConnectorWriteAnswer> {
		const conf = await config(call.id);
		if (!conf || conf.kind !== "s3" || (await isShared(call.id)))
			throw new Error(E_CONNECTOR_REFUSED);
		const request = await s3WriteRequest(conf, call.op).catch(() => {
			throw new Error(E_CONNECTOR_REFUSED);
		});
		const carriesBytes = request.bodyText === null && request.method === "PUT";
		const bodySize = call.body
			? call.body instanceof Uint8Array
				? call.body.byteLength
				: call.body.length
			: null;
		if (carriesBytes ? bodySize !== request.bodySize : call.body !== null)
			throw new Error(E_CONNECTOR_REFUSED);
		const url = new URL(request.url);
		if (!schemeAllowed(url, conf) || isLinkLocal(url.hostname))
			throw new Error(E_CONNECTOR_REFUSED);
		await refuseLinkLocalName(url.hostname);
		const bytes =
			call.body && !(call.body instanceof Uint8Array)
				? await readOriginal(call.body.name, call.body.offset, call.body.length).catch(() => {
						throw new Error(E_CONNECTOR_REFUSED);
					})
				: call.body;
		if (bytes && bytes.byteLength !== bodySize) throw new Error(E_CONNECTOR_REFUSED);
		const headers = await signS3Write(conf, request, now());
		const abort = new AbortController();
		const timer = setTimeout(() => abort.abort(), WRITE_TIMEOUT_MS);
		try {
			const res = await fetch(url.href, {
				method: request.method,
				headers,
				body: request.bodyText ?? (carriesBytes ? (bytes as Uint8Array<ArrayBuffer>) : null),
				redirect: "manual",
				credentials: "omit",
				cache: "no-store",
				signal: abort.signal,
			});
			const body = new TextDecoder().decode(scrubErrorBody(await readCapped(res)));
			return { status: res.status, etag: res.headers.get("etag"), body };
		} catch {
			throw new Error(E_CONNECTOR_NETWORK);
		} finally {
			clearTimeout(timer);
		}
	}

	return {
		async write(owner: number, value: unknown): Promise<ConnectorWriteAnswer> {
			const call = parseWrite(value);
			if (!call) throw new Error(E_CONNECTOR_REFUSED);
			if ((running.get(owner) ?? 0) >= MAX_WRITES_PER_PAGE) throw new Error(E_CONNECTOR_REFUSED);
			const untested = untestedIds?.has(call.id) ?? false;
			if (untested && draftTests && !draftTests.take()) throw new Error(E_KEY_TEST_LIMIT);
			if (untested) untestedIds?.delete(call.id);
			running.set(owner, (running.get(owner) ?? 0) + 1);
			try {
				return await send(call);
			} catch (err) {
				throw err instanceof Error &&
					(err.message === E_CONNECTOR_REFUSED || err.message === E_CONNECTOR_NETWORK)
					? err
					: new Error(E_CONNECTOR_NETWORK);
			} finally {
				const left = (running.get(owner) ?? 1) - 1;
				if (left > 0) running.set(owner, left);
				else running.delete(owner);
			}
		},
	};
}

export type ConnectorWrite = ReturnType<typeof createConnectorWrite>;
