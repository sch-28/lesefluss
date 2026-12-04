// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createS3Store, getBlobStore } from "./blob-store";

const config = {
	endpoint: "https://acct.r2.cloudflarestorage.com",
	region: "auto",
	bucket: "images",
	addressing: "path" as const,
	checksums: "sha256" as const,
	credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
};

type Call = { url: URL; init?: RequestInit };

function fakeFetch(answer: (call: Call) => Response) {
	const calls: Call[] = [];
	const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
		const call = { url: new URL(String(input)), init };
		calls.push(call);
		return answer(call);
	}) as typeof fetch;
	return { calls, fetchImpl };
}

/** A body that streams `total` bytes in chunks, with no Content-Length to go by. */
function streamed(total: number, chunk = 64 * 1024): Response {
	let sent = 0;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (sent >= total) return controller.close();
			const size = Math.min(chunk, total - sent);
			sent += size;
			controller.enqueue(new Uint8Array(size));
		},
	});
	return new Response(body);
}

afterEach(() => {
	vi.unstubAllEnvs();
});

const S3_ENV = [
	"S3_ENDPOINT",
	"S3_REGION",
	"S3_BUCKET",
	"S3_ACCESS_KEY_ID",
	"S3_SECRET_ACCESS_KEY",
	"S3_ADDRESSING",
	"S3_CHECKSUMS",
] as const;

describe("S3 blob store on R2", () => {
	it("signs a PUT for one key, its type and its exact length", () => {
		const store = createS3Store(config);
		const url = new URL(store.presignPut("uploads/u1", "image/png", 1234, 600));
		expect(url.origin).toBe("https://acct.r2.cloudflarestorage.com");
		expect(url.pathname).toBe("/images/uploads/u1");
		expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
		expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
	});

	it("signs a GET that is served as the measured type, as an attachment, never cached", () => {
		const store = createS3Store(config);
		const url = new URL(store.presignGet("blobs/abc", "image/webp", 300));
		expect(url.searchParams.get("response-content-type")).toBe("image/webp");
		expect(url.searchParams.get("response-content-disposition")).toBe("attachment");
		expect(url.searchParams.get("response-cache-control")).toBe("private, no-store");
		expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
	});

	it("reads an object, and a missing one as null", async () => {
		const { fetchImpl, calls } = fakeFetch(({ url }) =>
			url.pathname.endsWith("/there")
				? new Response(new Uint8Array([1, 2, 3]))
				: new Response("NoSuchKey", { status: 404 }),
		);
		const store = createS3Store(config, fetchImpl);
		expect(await store.read("there", 10)).toEqual({ bytes: Buffer.from([1, 2, 3]) });
		expect(await store.read("gone", 10)).toBeNull();
		expect(calls[0].url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
	});

	it("refuses a body over the cap by its declared length and while it streams", async () => {
		const declared = fakeFetch(
			() => new Response(new Uint8Array(5), { headers: { "content-length": "2000000" } }),
		);
		expect(await createS3Store(config, declared.fetchImpl).read("k", 1024 * 1024)).toEqual({
			tooLarge: true,
		});
		const undeclared = fakeFetch(() => streamed(2 * 1024 * 1024));
		expect(await createS3Store(config, undeclared.fetchImpl).read("k", 1024 * 1024)).toEqual({
			tooLarge: true,
		});
	});

	it("throws on a store error instead of reading it as missing", async () => {
		const { fetchImpl } = fakeFetch(() => new Response("", { status: 500 }));
		await expect(createS3Store(config, fetchImpl).read("k", 10)).rejects.toThrow("(500)");
	});

	it("writes with the signed type, and removing a missing object is no error", async () => {
		const { fetchImpl, calls } = fakeFetch(({ init }) =>
			init?.method === "DELETE"
				? new Response("", { status: 404 })
				: new Response("", { status: 200 }),
		);
		const store = createS3Store(config, fetchImpl);
		await store.write("blobs/abc", Buffer.from([9, 9]), "image/png");
		expect(calls[0].init?.method).toBe("PUT");
		expect(calls[0].init?.headers).toEqual({ "content-type": "image/png" });
		expect(calls[0].url.searchParams.get("X-Amz-SignedHeaders")).toBe(
			"content-length;content-type;host",
		);
		await expect(store.remove("blobs/abc")).resolves.toBeUndefined();
	});

	it("is not configured until all four old R2 env names are set", () => {
		for (const name of S3_ENV) vi.stubEnv(name, "");
		vi.stubEnv("R2_ACCOUNT_ID", "acct");
		vi.stubEnv("R2_ACCESS_KEY_ID", "id");
		vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
		vi.stubEnv("R2_BUCKET", "");
		expect(getBlobStore()).toBeNull();
		vi.stubEnv("R2_BUCKET", "images");
		expect(getBlobStore()).not.toBeNull();
	});
});

describe("S3 blob store from the S3_* env", () => {
	it("signs for the Hetzner bucket's own host and region", () => {
		vi.stubEnv("S3_ENDPOINT", "https://fsn1.your-objectstorage.com");
		vi.stubEnv("S3_REGION", "fsn1");
		vi.stubEnv("S3_BUCKET", "lesefluss");
		vi.stubEnv("S3_ACCESS_KEY_ID", "id");
		vi.stubEnv("S3_SECRET_ACCESS_KEY", "secret");
		vi.stubEnv("S3_ADDRESSING", "");
		vi.stubEnv("S3_CHECKSUMS", "sha256");
		const url = new URL(getBlobStore()?.presignPut("uploads/u1", "image/png", 3, 60) ?? "");
		expect(url.origin).toBe("https://lesefluss.fsn1.your-objectstorage.com");
		expect(url.pathname).toBe("/uploads/u1");
		expect(url.searchParams.get("X-Amz-Credential")).toMatch(/\/fsn1\/s3\/aws4_request$/);
	});

	it("is off while one S3_* name is missing, even with R2_* set", () => {
		vi.stubEnv("R2_ACCOUNT_ID", "acct");
		vi.stubEnv("R2_ACCESS_KEY_ID", "id");
		vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
		vi.stubEnv("R2_BUCKET", "images");
		vi.stubEnv("S3_ENDPOINT", "https://fsn1.your-objectstorage.com");
		vi.stubEnv("S3_REGION", "");
		vi.stubEnv("S3_BUCKET", "lesefluss");
		vi.stubEnv("S3_ACCESS_KEY_ID", "id");
		vi.stubEnv("S3_SECRET_ACCESS_KEY", "secret");
		expect(getBlobStore()).toBeNull();
	});
});
