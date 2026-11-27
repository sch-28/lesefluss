import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	compositeSha256,
	createR2OriginalStore,
	originalKey,
	sha256Base64,
} from "./original-store";

type Call = { url: URL; init: RequestInit };

function fakeFetch(answers: Array<() => Response>) {
	const calls: Call[] = [];
	const impl = (async (url: string, init: RequestInit = {}) => {
		calls.push({ url: new URL(url), init });
		const answer = answers.shift();
		if (!answer) throw new Error("unexpected store call");
		return answer();
	}) as typeof fetch;
	return { calls, impl };
}

const config = {
	accountId: "acct",
	bucket: "files",
	credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
};

const key = originalKey("user 1", "a".repeat(64));
const xml =
	(body: string, status = 200) =>
	() =>
		new Response(body, { status });

describe("original store keys and checksums", () => {
	it("keys a file per account and encodes the account id", () => {
		expect(key).toBe(`originals/user%201/${"a".repeat(64)}`);
	});

	it("matches S3's composite checksum: the SHA-256 of the part digests, then the count", () => {
		const parts = [Buffer.from("first part"), Buffer.from("second")];
		const digests = parts.map((p) => createHash("sha256").update(p).digest());
		const expected = `${createHash("sha256").update(Buffer.concat(digests)).digest("base64")}-2`;
		expect(compositeSha256(digests.map((d) => d.toString("hex")))).toBe(expected);
		expect(sha256Base64(digests[0].toString("hex"))).toBe(digests[0].toString("base64"));
	});
});

describe("createR2OriginalStore", () => {
	it("signs a GET as an attachment of opaque bytes with the given expiry", () => {
		const store = createR2OriginalStore(config, fakeFetch([]).impl);
		const url = new URL(store.presignGet(key, 900));
		expect(url.host).toBe("acct.r2.cloudflarestorage.com");
		expect(url.pathname).toBe(`/files/${key}`);
		expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
		expect(url.searchParams.get("response-content-type")).toBe("application/octet-stream");
		expect(url.searchParams.get("response-content-disposition")).toBe("attachment");
		expect(url.searchParams.get("response-cache-control")).toBe("private, no-store");
	});

	it("binds each part URL to its length and checksum", () => {
		const store = createR2OriginalStore(config, fakeFetch([]).impl);
		const signed = store.presignPart(key, "up/1", 3, 8_388_608, "c2hh", 1800);
		const url = new URL(signed.url);
		expect(url.searchParams.get("partNumber")).toBe("3");
		expect(url.searchParams.get("uploadId")).toBe("up/1");
		expect(url.searchParams.get("X-Amz-Expires")).toBe("1800");
		expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
			"content-length;host;x-amz-checksum-sha256",
		);
		expect(signed.headers).toEqual({ "x-amz-checksum-sha256": "c2hh" });
	});

	it("opens an upload with SHA-256 checksums and reads its id", async () => {
		const { calls, impl } = fakeFetch([
			xml(
				"<InitiateMultipartUploadResult><UploadId>id&amp;1</UploadId></InitiateMultipartUploadResult>",
			),
		]);
		const id = await createR2OriginalStore(config, impl).createUpload(key);
		expect(id).toBe("id&1");
		expect(calls[0].init.method).toBe("POST");
		expect(calls[0].url.searchParams.has("uploads")).toBe(true);
		expect(calls[0].init.headers).toEqual({ "x-amz-checksum-algorithm": "SHA256" });
		expect(calls[0].url.searchParams.get("X-Amz-SignedHeaders")).toBe(
			"host;x-amz-checksum-algorithm",
		);
		expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
	});

	it("refuses an upload id it cannot read", async () => {
		const { impl } = fakeFetch([xml("<InitiateMultipartUploadResult/>")]);
		await expect(createR2OriginalStore(config, impl).createUpload(key)).rejects.toThrow();
	});

	it("lists parts across pages, and null for a gone upload", async () => {
		const part = (n: number) =>
			`<Part><PartNumber>${n}</PartNumber><ETag>&quot;e${n}&quot;</ETag><Size>${n * 10}</Size><ChecksumSHA256>s${n}</ChecksumSHA256></Part>`;
		const { calls, impl } = fakeFetch([
			xml(
				`<ListPartsResult><IsTruncated>true</IsTruncated><NextPartNumberMarker>1</NextPartNumberMarker>${part(1)}</ListPartsResult>`,
			),
			xml(`<ListPartsResult><IsTruncated>false</IsTruncated>${part(2)}</ListPartsResult>`),
			xml("<Error><Code>NoSuchUpload</Code></Error>", 404),
		]);
		const store = createR2OriginalStore(config, impl);
		expect(await store.listParts(key, "u")).toEqual([
			{ partNumber: 1, etag: '"e1"', bytes: 10, sha256: "s1" },
			{ partNumber: 2, etag: '"e2"', bytes: 20, sha256: "s2" },
		]);
		expect(calls.map((c) => c.url.searchParams.get("part-number-marker"))).toEqual(["0", "1"]);
		expect(await store.listParts(key, "u")).toBeNull();
	});

	it("completes with escaped etags and fails on a late <Error> body", async () => {
		const { calls, impl } = fakeFetch([
			xml("<CompleteMultipartUploadResult/>"),
			xml("<Error><Code>InternalError</Code></Error>"),
			xml("", 500),
		]);
		const store = createR2OriginalStore(config, impl);
		const parts = [{ partNumber: 1, etag: '"a&b"', bytes: 1, sha256: "s1" }];
		await store.completeUpload(key, "u", parts);
		expect(calls[0].init.body).toBe(
			"<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>&quot;a&amp;b&quot;</ETag><ChecksumSHA256>s1</ChecksumSHA256></Part></CompleteMultipartUpload>",
		);
		await expect(store.completeUpload(key, "u", parts)).rejects.toThrow();
		await expect(store.completeUpload(key, "u", parts)).rejects.toThrow();
	});

	it("aborts and removes without failing on a missing upload or object", async () => {
		const { calls, impl } = fakeFetch([xml("", 404), xml("", 404), xml("", 500)]);
		const store = createR2OriginalStore(config, impl);
		await store.abortUpload(key, "u");
		await store.remove(key);
		expect(calls.map((c) => c.init.method)).toEqual(["DELETE", "DELETE"]);
		expect(calls[0].url.searchParams.get("uploadId")).toBe("u");
		expect(calls[1].url.searchParams.has("uploadId")).toBe(false);
		await expect(store.remove(key)).rejects.toThrow();
	});

	it("heads with checksum mode and reads length and checksum", async () => {
		const { calls, impl } = fakeFetch([
			() =>
				new Response(null, {
					status: 200,
					headers: { "content-length": "42", "x-amz-checksum-sha256": "c-2" },
				}),
			() => new Response(null, { status: 404 }),
		]);
		const store = createR2OriginalStore(config, impl);
		expect(await store.head(key)).toEqual({ bytes: 42, sha256: "c-2" });
		expect(calls[0].init.headers).toEqual({ "x-amz-checksum-mode": "ENABLED" });
		expect(calls[0].url.searchParams.get("X-Amz-SignedHeaders")).toBe("host;x-amz-checksum-mode");
		expect(await store.head(key)).toBeNull();
	});
});
