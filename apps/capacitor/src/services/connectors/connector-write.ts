import {
	MAX_WRITE_BYTES,
	plainHttpHostOf,
	type S3WriteOp,
	type S3WriteRequest,
	s3WriteRequest,
	signS3Write,
} from "@lesefluss/core/connectors";
import { queries } from "../db/queries";
import { getDesktopBridge } from "../desktop";
import {
	ConnectorHttpError,
	isSchemeAllowed,
	native,
	plainHttpGrantFor,
	shellError,
} from "./connector-http";
import { loadConnectorConfig } from "./secrets";

/**
 * A write's body: bytes in memory, on Android a range of a file in the app's
 * own storage, which the plugin streams from disk, or on the desktop a range
 * of a stored original, which the shell reads itself.
 */
export type WriteBody =
	| { bytes: Uint8Array }
	| { nativeFile: { path: string; offset: number; length: number } }
	| { original: { name: string; offset: number; length: number } }
	| null;

export type WriteAnswer = { status: number; etag: string | null; body: string };

const ERROR_BODY_CHARS = 64 * 1024;

// Android's bridge carries bytes as base64; anything larger goes as a file range.
const MAX_INLINE_NATIVE_BYTES = 48 * 1024;

const refused = () => new ConnectorHttpError("refused", "Write refused");

function bodySize(body: WriteBody): number | null {
	if (!body) return null;
	if ("bytes" in body) return body.bytes.byteLength;
	return "nativeFile" in body ? body.nativeFile.length : body.original.length;
}

function bodyFits(request: S3WriteRequest, body: WriteBody): boolean {
	if (request.method !== "PUT") return body === null;
	const size = bodySize(body);
	return size !== null && size === request.bodySize && size <= MAX_WRITE_BYTES;
}

function toBase64(bytes: Uint8Array): string {
	let text = "";
	for (const byte of bytes) text += String.fromCharCode(byte);
	return btoa(text);
}

/**
 * One S3 write op to the user's own connection: built from its bucket and a
 * key under its folder, never from an address the caller names. A shared
 * connection or an OPDS catalog is never written to. On the desktop the
 * shell builds and signs it with the keys it holds.
 */
export async function connectorWrite(
	connectionId: string,
	op: S3WriteOp,
	body: WriteBody,
): Promise<WriteAnswer> {
	const row = (await queries.getConnectors()).find((c) => c.id === connectionId);
	if (!row || row.kind !== "s3" || row.sharedBy) throw refused();

	const shell = getDesktopBridge()?.connectors;
	if (shell) {
		if (!shell.write || (body && "nativeFile" in body)) throw refused();
		try {
			return await shell.write({
				connection: { id: connectionId },
				op,
				body: !body ? null : "bytes" in body ? body.bytes : { original: body.original },
			});
		} catch (err) {
			throw shellError(err);
		}
	}

	const config = await loadConnectorConfig(connectionId);
	if (!config || config.kind !== "s3") throw refused();
	let request: S3WriteRequest;
	try {
		request = await s3WriteRequest(config, op);
	} catch {
		throw refused();
	}
	const plainHttpHost = plainHttpHostOf(config);
	if (!bodyFits(request, body) || !isSchemeAllowed(request.url, plainHttpHost)) throw refused();
	const headers = await signS3Write(config, request, new Date());

	if (body && "original" in body) throw refused();
	if (native) {
		if (body && "bytes" in body && body.bytes.byteLength > MAX_INLINE_NATIVE_BYTES) throw refused();
		try {
			const plainHttpGrant = plainHttpHost ? await plainHttpGrantFor(native, plainHttpHost) : null;
			const answer = await native.write({
				url: request.url,
				method: request.method,
				headers,
				plainHttpGrant,
				...(request.bodyText !== null ? { bodyText: request.bodyText } : {}),
				...(body && "bytes" in body ? { bodyBase64: toBase64(body.bytes) } : {}),
				...(body && "nativeFile" in body
					? {
							filePath: body.nativeFile.path,
							offset: body.nativeFile.offset,
							length: body.nativeFile.length,
						}
					: {}),
			});
			return { ...answer, body: answer.body.slice(0, ERROR_BODY_CHARS) };
		} catch (err) {
			if ((err as { code?: string }).code === "REFUSED") throw refused();
			throw new ConnectorHttpError("network", "No answer from the server");
		}
	}

	if (body && !("bytes" in body)) throw refused();
	let res: Response;
	try {
		res = await fetch(request.url, {
			method: request.method,
			headers,
			body: body ? new Blob([body.bytes as BlobPart]) : request.bodyText,
			credentials: "omit",
			redirect: "error",
			cache: "no-store",
		});
	} catch {
		// The browser hides why: unreachable, or a CORS rule without the write methods.
		throw new ConnectorHttpError("cors", "No readable answer");
	}
	const text = await res.text().catch(() => "");
	return {
		status: res.status,
		etag: res.headers.get("etag"),
		body: text.slice(0, ERROR_BODY_CHARS),
	};
}
