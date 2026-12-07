// Loaded by scripts/s3-probe.mjs under Node's type stripping: type-only imports,
// so the script hands in what this needs at runtime.
import { createHash, randomUUID } from "node:crypto";
import type { PresignInput } from "../blobs/sigv4";
import type { S3Config } from "./s3-config";

export type ProbeResult = { feature: string; ok: boolean; note?: string };

export type ProbeDeps = {
	config: S3Config;
	presign: (input: PresignInput) => string;
	objectUrl: (config: S3Config, key: string) => URL;
	fetch: typeof fetch;
	/** The app origin a browser sends; null skips the CORS checks. */
	origin: string | null;
	/** Every part but the last; real S3 stores want at least 5 MiB. */
	partBytes?: number;
};

const CHECKSUM_HEADER = "x-amz-checksum-sha256";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();

function tag(xml: string, name: string): string[] {
	return [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]);
}

const unescapeXml = (value: string) =>
	value
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");

const escapeXml = (value: string) =>
	value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Status only: an S3 error body can name the access key, and nothing here prints a body. */
async function status(res: Response): Promise<number> {
	await res.body?.cancel().catch(() => {});
	return res.status;
}

function fill(bytes: number, seed: number): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(bytes);
	for (let i = 0; i < bytes; i++) out[i] = (i * 31 + seed) & 0xff;
	return out;
}

/**
 * Tries each feature the server's object store needs against a real bucket,
 * under a fresh `lesefluss-probe/<uuid>/` prefix it removes again. Never
 * returns a credential or a response body.
 */
export async function runProbe(deps: ProbeDeps): Promise<ProbeResult[]> {
	const { config, presign, origin } = deps;
	// A hanging store must not stall the probe before its cleanup.
	const fetchImpl: typeof fetch = (input, init) =>
		deps.fetch(input, { ...init, signal: AbortSignal.timeout(60_000) });
	const partBytes = deps.partBytes ?? 5 * 1024 * 1024;
	const prefix = `lesefluss-probe/${randomUUID()}`;
	const results: ProbeResult[] = [];
	const leftovers = new Set<string>();
	const openUploads = new Map<string, string>();

	const sign = (
		method: PresignInput["method"],
		key: string,
		extra: { signedHeaders?: Record<string, string>; query?: Record<string, string> } = {},
	) =>
		presign({
			method,
			url: deps.objectUrl(config, key),
			credentials: config.credentials,
			region: config.region,
			expiresSeconds: 300,
			now: new Date(),
			...extra,
		});

	async function step(feature: string, run: () => Promise<true | string>): Promise<boolean> {
		try {
			const outcome = await run();
			results.push(
				outcome === true ? { feature, ok: true } : { feature, ok: false, note: outcome },
			);
			return outcome === true;
		} catch (error) {
			const note = error instanceof Error ? error.name : "error";
			results.push({ feature, ok: false, note: `request failed (${note})` });
			return false;
		}
	}

	const objectKey = `${prefix}/object`;
	const body = fill(1024, 7);
	const putOk = await step("presigned PUT", async () => {
		const url = sign("PUT", objectKey, {
			signedHeaders: { "content-type": "application/octet-stream", "content-length": "1024" },
		});
		leftovers.add(objectKey);
		const code = await status(
			await fetchImpl(url, {
				method: "PUT",
				body,
				headers: { "content-type": "application/octet-stream" },
			}),
		);
		return code === 200 || `status ${code}`;
	});

	await step("presigned GET", async () => {
		if (!putOk) return "skipped: no object";
		const res = await fetchImpl(
			sign("GET", objectKey, { query: { "response-content-disposition": "attachment" } }),
		);
		if (!res.ok) return `status ${await status(res)}`;
		const got = new Uint8Array(await res.arrayBuffer());
		return Buffer.compare(Buffer.from(got), Buffer.from(body)) === 0 || "bytes differ";
	});

	await step("HEAD", async () => {
		if (!putOk) return "skipped: no object";
		const res = await fetchImpl(sign("HEAD", objectKey), { method: "HEAD" });
		await status(res);
		if (!res.ok) return `status ${res.status}`;
		return res.headers.get("content-length") === "1024" || "wrong content-length";
	});

	const parts = [fill(partBytes, 1), fill(1000, 2)];
	const partDigests = parts.map(sha256);
	const multipartKey = `${prefix}/multipart`;

	async function createUpload(key: string, withChecksums: boolean): Promise<string | null> {
		const headers: Record<string, string> = withChecksums
			? { "x-amz-checksum-algorithm": "SHA256" }
			: {};
		const res = await fetchImpl(
			sign("POST", key, { query: { uploads: "" }, signedHeaders: headers }),
			{
				method: "POST",
				headers,
			},
		);
		if (!res.ok) {
			await status(res);
			return null;
		}
		const id = tag(await res.text(), "UploadId")[0];
		if (!id) return null;
		const uploadId = unescapeXml(id);
		openUploads.set(uploadId, key);
		leftovers.add(key);
		return uploadId;
	}

	async function putPart(
		key: string,
		uploadId: string,
		partNumber: number,
		bytes: Uint8Array<ArrayBuffer>,
		checksum: string | null,
	): Promise<Response> {
		const headers: Record<string, string> = checksum ? { [CHECKSUM_HEADER]: checksum } : {};
		return fetchImpl(
			sign("PUT", key, {
				query: { partNumber: String(partNumber), uploadId },
				signedHeaders: { ...headers, "content-length": String(bytes.byteLength) },
			}),
			{ method: "PUT", body: bytes, headers },
		);
	}

	async function listParts(key: string, uploadId: string) {
		const res = await fetchImpl(sign("GET", key, { query: { uploadId } }));
		if (!res.ok) return { status: await status(res), parts: [] };
		const xml = await res.text();
		return {
			status: res.status,
			parts: tag(xml, "Part").map((part) => ({
				partNumber: Number(tag(part, "PartNumber")[0]),
				etag: unescapeXml(tag(part, "ETag")[0] ?? ""),
				sha256: tag(part, "ChecksumSHA256")[0] ?? null,
			})),
		};
	}

	async function complete(
		key: string,
		uploadId: string,
		listed: { partNumber: number; etag: string; sha256: string | null }[],
	): Promise<true | string> {
		const xml = `<CompleteMultipartUpload>${listed
			.map(
				(p) =>
					`<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag>${
						p.sha256 ? `<ChecksumSHA256>${escapeXml(p.sha256)}</ChecksumSHA256>` : ""
					}</Part>`,
			)
			.join("")}</CompleteMultipartUpload>`;
		const res = await fetchImpl(sign("POST", key, { query: { uploadId } }), {
			method: "POST",
			body: xml,
			headers: { "content-type": "application/xml" },
		});
		const text = await res.text();
		if (!res.ok) return `status ${res.status}`;
		if (text.includes("<Error>")) return "error in body";
		openUploads.delete(uploadId);
		return true;
	}

	let uploadId: string | null = null;
	await step("multipart create with SHA-256 checksums", async () => {
		uploadId = await createUpload(multipartKey, true);
		return uploadId !== null || "refused";
	});

	let partsOk = false;
	await step(`part PUT with ${CHECKSUM_HEADER}`, async () => {
		if (!uploadId) return "skipped: no upload";
		for (const [i, bytes] of parts.entries()) {
			const code = await status(
				await putPart(multipartKey, uploadId, i + 1, bytes, partDigests[i].toString("base64")),
			);
			if (code !== 200) return `part ${i + 1}: status ${code}`;
		}
		partsOk = true;
		return true;
	});

	await step("part PUT with a wrong checksum is refused", async () => {
		if (!uploadId) return "skipped: no upload";
		const code = await status(
			await putPart(multipartKey, uploadId, 3, parts[1], partDigests[0].toString("base64")),
		);
		return (code >= 400 && code < 500) || `accepted (status ${code})`;
	});

	let listed: { partNumber: number; etag: string; sha256: string | null }[] = [];
	await step("list parts with ChecksumSHA256", async () => {
		if (!uploadId || !partsOk) return "skipped: no parts";
		const answer = await listParts(multipartKey, uploadId);
		if (answer.status !== 200) return `status ${answer.status}`;
		listed = answer.parts.filter((p) => p.partNumber <= parts.length);
		if (listed.length !== parts.length) return `${listed.length} of ${parts.length} parts listed`;
		return (
			listed.every((p, i) => p.sha256 === partDigests[i].toString("base64")) ||
			"no or wrong ChecksumSHA256"
		);
	});

	let completed = false;
	await step("complete multipart", async () => {
		if (!uploadId || listed.length !== parts.length) return "skipped: no parts";
		const outcome = await complete(multipartKey, uploadId, listed);
		completed = outcome === true;
		return outcome;
	});

	await step("HEAD with checksum mode (composite SHA-256)", async () => {
		if (!completed) return "skipped: not completed";
		const headers = { "x-amz-checksum-mode": "ENABLED" };
		const res = await fetchImpl(sign("HEAD", multipartKey, { signedHeaders: headers }), {
			method: "HEAD",
			headers,
		});
		await status(res);
		if (!res.ok) return `status ${res.status}`;
		const composite = `${sha256(Buffer.concat(partDigests)).toString("base64")}-${parts.length}`;
		const reported = res.headers.get(CHECKSUM_HEADER);
		if (!reported) return "no checksum header";
		return (
			reported === composite || `${reported}-${parts.length}` === composite || "checksum differs"
		);
	});

	await step("multipart abort", async () => {
		const abortKey = `${prefix}/aborted`;
		const id = await createUpload(abortKey, true);
		if (!id) return "create refused";
		const code = await status(
			await fetchImpl(sign("DELETE", abortKey, { query: { uploadId: id } }), { method: "DELETE" }),
		);
		if (code !== 204 && code !== 200) return `status ${code}`;
		openUploads.delete(id);
		const after = await listParts(abortKey, id);
		return after.status === 404 || `upload still listed (status ${after.status})`;
	});

	await step("multipart without checksums, server hash (S3_CHECKSUMS=server)", async () => {
		const plainKey = `${prefix}/plain`;
		const id = await createUpload(plainKey, false);
		if (!id) return "create refused";
		for (const [i, bytes] of parts.entries()) {
			const code = await status(await putPart(plainKey, id, i + 1, bytes, null));
			if (code !== 200) return `part ${i + 1}: status ${code}`;
		}
		const answer = await listParts(plainKey, id);
		if (answer.parts.length !== parts.length) return "parts not listed";
		const outcome = await complete(plainKey, id, answer.parts);
		if (outcome !== true) return outcome;
		const res = await fetchImpl(sign("GET", plainKey));
		if (!res.ok) return `read status ${await status(res)}`;
		const got = Buffer.from(await res.arrayBuffer());
		return Buffer.compare(got, Buffer.concat(parts)) === 0 || "bytes differ";
	});

	if (origin) {
		await step(`CORS preflight PUT from ${origin}`, async () => {
			const res = await fetchImpl(sign("PUT", `${prefix}/cors`), {
				method: "OPTIONS",
				headers: {
					origin,
					"access-control-request-method": "PUT",
					"access-control-request-headers": `content-type,${CHECKSUM_HEADER}`,
				},
			});
			await status(res);
			if (!res.ok) return `status ${res.status}`;
			const allowOrigin = res.headers.get("access-control-allow-origin");
			if (allowOrigin !== origin && allowOrigin !== "*") return "origin not allowed";
			const methods = (res.headers.get("access-control-allow-methods") ?? "").toUpperCase();
			if (!methods.includes("PUT")) return "PUT not allowed";
			const allowed = (res.headers.get("access-control-allow-headers") ?? "").toLowerCase();
			if (allowed.trim() === "*") return true;
			return (
				(allowed.includes("content-type") && allowed.includes(CHECKSUM_HEADER)) ||
				"checksum or content-type header not allowed"
			);
		});
		await step(`CORS GET from ${origin}`, async () => {
			if (!putOk) return "skipped: no object";
			const res = await fetchImpl(sign("GET", objectKey), { headers: { origin } });
			await status(res);
			if (!res.ok) return `status ${res.status}`;
			const allowOrigin = res.headers.get("access-control-allow-origin");
			return allowOrigin === origin || allowOrigin === "*" || "origin not allowed";
		});
	}

	await step("cleanup", async () => {
		const failed: string[] = [];
		const remove = async (url: string, name: string) => {
			try {
				const code = await status(await fetchImpl(url, { method: "DELETE" }));
				if (code !== 204 && code !== 200 && code !== 404) failed.push(name);
			} catch {
				failed.push(name);
			}
		};
		for (const [id, key] of openUploads) {
			await remove(
				sign("DELETE", key, { query: { uploadId: id } }),
				`upload of ${key.slice(prefix.length + 1)}`,
			);
		}
		for (const key of leftovers) await remove(sign("DELETE", key), key.slice(prefix.length + 1));
		return failed.length === 0 || `left behind under ${prefix}: ${failed.join(", ")}`;
	});

	return results;
}

/** Which S3_CHECKSUMS the results call for, or null when the bucket cannot hold originals at all. */
export function checksumsAdvice(results: readonly ProbeResult[]): "sha256" | "server" | null {
	const ok = (prefix: string) => results.some((r) => r.feature.startsWith(prefix) && r.ok);
	if (
		ok("part PUT with x-amz") &&
		ok("part PUT with a wrong checksum") &&
		ok("list parts with ChecksumSHA256") &&
		ok("complete multipart") &&
		ok("HEAD with checksum mode")
	) {
		return "sha256";
	}
	return ok("multipart without checksums") ? "server" : null;
}
