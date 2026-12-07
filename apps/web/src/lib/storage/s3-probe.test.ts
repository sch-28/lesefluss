// @vitest-environment node
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { presignUrl } from "../blobs/sigv4";
import { objectUrl, type S3Config } from "./s3-config";
import { checksumsAdvice, runProbe } from "./s3-probe";

const ORIGIN = "https://lesefluss.app";
const b64 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("base64");

type Part = { bytes: Buffer; etag: string; sha256: string | null };

/**
 * A bucket in maps, answering the S3 calls the probe makes. `checksums: false`
 * is a store that ignores the SHA-256 headers: it neither checks nor reports them.
 * `multipart: false` refuses every multipart create with a 400. `corsHeaders` makes the
 * preflight echo only the requested headers in that list, as a strict CORS rule does.
 */
function fakeS3(opts: {
	checksums: boolean;
	bucket: string;
	addressing: "virtual" | "path";
	multipart?: boolean;
	corsHeaders?: readonly string[];
}) {
	const objects = new Map<string, { bytes: Buffer; sha256: string | null }>();
	const uploads = new Map<string, { key: string; parts: Map<number, Part>; checksums: boolean }>();

	const keyOf = (url: URL) => {
		const path = decodeURIComponent(url.pathname.slice(1));
		if (opts.addressing === "virtual") return path;
		return path.startsWith(`${opts.bucket}/`) ? path.slice(opts.bucket.length + 1) : null;
	};
	const cors = (req: Request): Record<string, string> =>
		req.headers.get("origin") === ORIGIN ? { "access-control-allow-origin": ORIGIN } : {};

	async function handle(req: Request): Promise<Response> {
		const url = new URL(req.url);
		const key = keyOf(url);
		if (!key) return new Response("NoSuchBucket", { status: 404 });
		if (req.method === "OPTIONS") {
			if (req.headers.get("origin") !== ORIGIN) return new Response(null, { status: 403 });
			return new Response(null, {
				status: 200,
				headers: {
					"access-control-allow-origin": ORIGIN,
					"access-control-allow-methods": "GET, PUT, HEAD",
					"access-control-allow-headers": (req.headers.get("access-control-request-headers") ?? "")
						.split(",")
						.filter((name) => !opts.corsHeaders || opts.corsHeaders.includes(name.trim()))
						.join(","),
				},
			});
		}
		if (!url.searchParams.get("X-Amz-Signature")) return new Response(null, { status: 403 });
		// A real store refuses a request that lacks a header it was signed with (fetch sets
		// content-length itself; the spawned-script test below gets it on the wire).
		const signed = (url.searchParams.get("X-Amz-SignedHeaders") ?? "").split(";");
		if (
			signed.some((name) => name !== "host" && name !== "content-length" && !req.headers.has(name))
		) {
			return new Response("SignatureDoesNotMatch", { status: 403 });
		}
		const uploadId = url.searchParams.get("uploadId");
		const upload = uploadId ? uploads.get(uploadId) : undefined;
		if (req.method === "POST" && url.searchParams.has("uploads")) {
			if (opts.multipart === false) return new Response("InvalidRequest", { status: 400 });
			const id = randomUUID();
			const checksums = opts.checksums && req.headers.get("x-amz-checksum-algorithm") === "SHA256";
			uploads.set(id, { key, parts: new Map(), checksums });
			return new Response(
				`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
			);
		}
		if (uploadId && !upload) return new Response("NoSuchUpload", { status: 404 });
		if (upload) {
			if (req.method === "PUT") {
				const bytes = Buffer.from(await req.arrayBuffer());
				const sent = req.headers.get("x-amz-checksum-sha256");
				if (opts.checksums && sent && sent !== b64(bytes)) {
					return new Response("BadDigest", { status: 400 });
				}
				const partNumber = Number(url.searchParams.get("partNumber"));
				const etag = `"${createHash("md5").update(bytes).digest("hex")}"`;
				upload.parts.set(partNumber, {
					bytes,
					etag,
					sha256: opts.checksums && sent ? sent : null,
				});
				return new Response(null, { status: 200, headers: { etag } });
			}
			if (req.method === "GET") {
				const parts = [...upload.parts.entries()]
					.sort(([a], [b]) => a - b)
					.map(
						([n, p]) =>
							`<Part><PartNumber>${n}</PartNumber><ETag>${p.etag.replace(/"/g, "&quot;")}</ETag><Size>${p.bytes.length}</Size>${
								p.sha256 ? `<ChecksumSHA256>${p.sha256}</ChecksumSHA256>` : ""
							}</Part>`,
					)
					.join("");
				return new Response(
					`<ListPartsResult><IsTruncated>false</IsTruncated>${parts}</ListPartsResult>`,
				);
			}
			if (req.method === "POST") {
				const numbers = [...(await req.text()).matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map(
					(m) => Number(m[1]),
				);
				const parts = numbers.map((n) => upload.parts.get(n) as Part);
				const digests = parts.map((p) => Buffer.from(p.sha256 ?? "", "base64"));
				objects.set(key, {
					bytes: Buffer.concat(parts.map((p) => p.bytes)),
					sha256:
						upload.checksums && parts.every((p) => p.sha256)
							? `${createHash("sha256").update(Buffer.concat(digests)).digest("base64")}-${parts.length}`
							: null,
				});
				uploads.delete(uploadId as string);
				return new Response("<CompleteMultipartUploadResult/>");
			}
			if (req.method === "DELETE") {
				uploads.delete(uploadId as string);
				return new Response(null, { status: 204 });
			}
		}
		const object = objects.get(key);
		if (req.method === "PUT") {
			objects.set(key, { bytes: Buffer.from(await req.arrayBuffer()), sha256: null });
			return new Response(null, { status: 200 });
		}
		if (req.method === "DELETE") {
			objects.delete(key);
			return new Response(null, { status: 204 });
		}
		if (!object) return new Response("NoSuchKey", { status: 404, headers: cors(req) });
		if (req.method === "HEAD") {
			const headers: Record<string, string> = { "content-length": String(object.bytes.length) };
			if (object.sha256 && req.headers.get("x-amz-checksum-mode") === "ENABLED") {
				headers["x-amz-checksum-sha256"] = object.sha256;
			}
			return new Response(null, { status: 200, headers });
		}
		return new Response(new Uint8Array(object.bytes), { status: 200, headers: cors(req) });
	}

	const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) =>
		handle(new Request(input, init))) as typeof fetch;
	return { objects, uploads, handle, fetchImpl };
}

const SECRET = "probe-secret-never-printed";
const KEY_ID = "probe-key-id-never-printed";

const hetzner = (checksums: boolean): S3Config => ({
	endpoint: "https://fsn1.your-objectstorage.com",
	region: "fsn1",
	bucket: "probe-bucket",
	addressing: "virtual",
	checksums: checksums ? "sha256" : "server",
	credentials: { accessKeyId: KEY_ID, secretAccessKey: SECRET },
});

describe("runProbe against a fake bucket", () => {
	it("says yes to every feature of a full S3 store and leaves nothing behind", async () => {
		const s3 = fakeS3({ checksums: true, bucket: "probe-bucket", addressing: "virtual" });
		const hosts = new Set<string>();
		const results = await runProbe({
			config: hetzner(true),
			presign: presignUrl,
			objectUrl,
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				hosts.add(new URL(String(input)).host);
				return s3.fetchImpl(input, init);
			}) as typeof fetch,
			origin: ORIGIN,
			partBytes: 64,
		});
		expect(results.filter((r) => !r.ok)).toEqual([]);
		expect(results.map((r) => r.feature)).toEqual([
			"presigned PUT",
			"presigned GET",
			"HEAD",
			"multipart create with SHA-256 checksums",
			"part PUT with x-amz-checksum-sha256",
			"part PUT with a wrong checksum is refused",
			"list parts with ChecksumSHA256",
			"complete multipart",
			"HEAD with checksum mode (composite SHA-256)",
			"multipart abort",
			"multipart without checksums, server hash (S3_CHECKSUMS=server)",
			`CORS preflight PUT from ${ORIGIN}`,
			`CORS GET from ${ORIGIN}`,
			"cleanup",
		]);
		expect(checksumsAdvice(results)).toBe("sha256");
		expect([...hosts]).toEqual(["probe-bucket.fsn1.your-objectstorage.com"]);
		expect(s3.objects.size).toBe(0);
		expect(s3.uploads.size).toBe(0);
	});

	it("says no to the checksum features of a store that ignores them, and advises the server hash", async () => {
		const s3 = fakeS3({ checksums: false, bucket: "probe-bucket", addressing: "virtual" });
		const results = await runProbe({
			config: hetzner(true),
			presign: presignUrl,
			objectUrl,
			fetch: s3.fetchImpl,
			origin: null,
			partBytes: 64,
		});
		const failed = results.filter((r) => !r.ok).map((r) => r.feature);
		expect(failed).toEqual([
			"part PUT with a wrong checksum is refused",
			"list parts with ChecksumSHA256",
			"HEAD with checksum mode (composite SHA-256)",
		]);
		expect(checksumsAdvice(results)).toBe("server");
		expect(s3.objects.size).toBe(0);
		expect(s3.uploads.size).toBe(0);
	});
});

describe("runProbe against a stricter or poorer fake bucket (LESE-354)", () => {
	const probe = (s3: ReturnType<typeof fakeS3>, origin: string | null = null) =>
		runProbe({
			config: hetzner(true),
			presign: presignUrl,
			objectUrl,
			fetch: s3.fetchImpl,
			origin,
			partBytes: 64,
		});

	it("advises nothing for a store that answers every multipart create with a 4xx", async () => {
		const s3 = fakeS3({
			checksums: true,
			bucket: "probe-bucket",
			addressing: "virtual",
			multipart: false,
		});
		const results = await probe(s3);
		const failed = results.filter((r) => !r.ok).map((r) => r.feature);
		expect(failed).toContain("multipart create with SHA-256 checksums");
		expect(failed).toContain("multipart without checksums, server hash (S3_CHECKSUMS=server)");
		expect(results.find((r) => r.feature === "presigned PUT")?.ok).toBe(true);
		expect(checksumsAdvice(results)).toBeNull();
		expect(s3.objects.size).toBe(0);
	});

	it("fails the preflight of a CORS rule that does not allow the checksum header", async () => {
		const s3 = fakeS3({
			checksums: true,
			bucket: "probe-bucket",
			addressing: "virtual",
			corsHeaders: ["content-type"],
		});
		const preflight = (await probe(s3, ORIGIN)).find((r) => r.feature.startsWith("CORS preflight"));
		expect(preflight).toMatchObject({
			ok: false,
			note: "checksum or content-type header not allowed",
		});
	});

	it("passes the preflight of a strict CORS rule that lists both headers", async () => {
		const s3 = fakeS3({
			checksums: true,
			bucket: "probe-bucket",
			addressing: "virtual",
			corsHeaders: ["content-type", "x-amz-checksum-sha256"],
		});
		const results = await probe(s3, ORIGIN);
		expect(results.filter((r) => !r.ok)).toEqual([]);
	});
});

describe("scripts/s3-probe.mjs", () => {
	let server: Server | undefined;
	afterEach(() => {
		server?.close();
		server = undefined;
	});

	const script = fileURLToPath(new URL("../../../scripts/s3-probe.mjs", import.meta.url));
	const runScript = (env: Record<string, string>) =>
		new Promise<{ code: number | null; out: string }>((resolve) => {
			const child = spawn(
				process.execPath,
				["--experimental-strip-types", "--no-warnings", script, "--origin", ORIGIN],
				{ env: { PATH: process.env.PATH ?? "", ...env } },
			);
			let out = "";
			child.stdout.on("data", (d) => {
				out += d;
			});
			child.stderr.on("data", (d) => {
				out += d;
			});
			child.on("close", (exitCode) => resolve({ code: exitCode, out }));
		});

	/** The fake bucket over HTTP on a free port; resolves the env that points the script at it. */
	async function serve(s3: ReturnType<typeof fakeS3>): Promise<Record<string, string>> {
		const http = createServer(async (req, res) => {
			const chunks: Buffer[] = [];
			for await (const chunk of req) chunks.push(chunk as Buffer);
			const headers = new Headers();
			for (const [name, value] of Object.entries(req.headers)) {
				if (typeof value === "string") headers.set(name, value);
			}
			const answer = await s3.handle(
				new Request(`http://127.0.0.1${req.url}`, {
					method: req.method,
					headers,
					body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
				}),
			);
			const body = Buffer.from(await answer.arrayBuffer());
			res.writeHead(answer.status, Object.fromEntries(answer.headers));
			res.end(req.method === "HEAD" ? undefined : body);
		});
		server = http;
		await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
		const { port } = http.address() as AddressInfo;
		return {
			S3_ENDPOINT: `http://127.0.0.1:${port}`,
			S3_REGION: "probe-region",
			S3_BUCKET: "probe-bucket",
			S3_ACCESS_KEY_ID: KEY_ID,
			S3_SECRET_ACCESS_KEY: SECRET,
			S3_ADDRESSING: "path",
		};
	}

	it("prints yes per feature and never an env value, over a local fake bucket", async () => {
		const s3 = fakeS3({ checksums: true, bucket: "probe-bucket", addressing: "path" });
		const env = await serve(s3);
		const port = new URL(env.S3_ENDPOINT).port;
		const { code, out } = await runScript(env);
		expect(out).toContain("yes  presigned PUT");
		expect(out).toContain("yes  cleanup");
		expect(out).toContain("S3_CHECKSUMS to use: sha256");
		expect(out).not.toMatch(/^no /m);
		for (const value of [SECRET, KEY_ID, "probe-bucket", "probe-region", String(port)]) {
			expect(out).not.toContain(value);
		}
		expect(code).toBe(0);
		expect(s3.objects.size).toBe(0);
		expect(s3.uploads.size).toBe(0);
	}, 20_000);

	it("exits 1 when a feature fails (LESE-354)", async () => {
		const s3 = fakeS3({
			checksums: true,
			bucket: "probe-bucket",
			addressing: "path",
			multipart: false,
		});
		const { code, out } = await runScript(await serve(s3));
		expect(out).toContain("This bucket cannot hold synced original files");
		expect(code).toBe(1);
	}, 20_000);

	it("exits 2 without a config and on a bad --origin (LESE-354)", async () => {
		expect((await runScript({})).code).toBe(2);
		const env = await serve(
			fakeS3({ checksums: true, bucket: "probe-bucket", addressing: "path" }),
		);
		const bad = await new Promise<number | null>((resolve) => {
			spawn(
				process.execPath,
				["--experimental-strip-types", "--no-warnings", script, "--origin", "nope"],
				{
					env: { PATH: process.env.PATH ?? "", ...env },
				},
			).on("close", resolve);
		});
		expect(bad).toBe(2);
	}, 20_000);
});
