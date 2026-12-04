// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createS3Store } from "../blobs/blob-store";
import { presignUrl } from "../blobs/sigv4";
import { objectUrl, type S3Config, s3ConfigFromEnv, storageOrigin } from "./s3-config";

const AWS_DOC_KEYS = {
	accessKeyId: "AKIAIOSFODNN7EXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};

const HETZNER = {
	S3_ENDPOINT: "https://fsn1.your-objectstorage.com",
	S3_REGION: "fsn1",
	S3_BUCKET: "mybucket",
	S3_ACCESS_KEY_ID: AWS_DOC_KEYS.accessKeyId,
	S3_SECRET_ACCESS_KEY: AWS_DOC_KEYS.secretAccessKey,
};

const R2 = {
	R2_ACCOUNT_ID: "acct",
	R2_BUCKET: "images",
	R2_ACCESS_KEY_ID: AWS_DOC_KEYS.accessKeyId,
	R2_SECRET_ACCESS_KEY: AWS_DOC_KEYS.secretAccessKey,
};

const configOf = (env: Record<string, string>) => {
	const { config } = s3ConfigFromEnv(env);
	if (!config) throw new Error("no config");
	return config;
};

afterEach(() => {
	vi.useRealTimers();
});

describe("s3ConfigFromEnv", () => {
	it("reads Hetzner's S3_* env, virtual-hosted with SHA-256 checksums by default", () => {
		expect(s3ConfigFromEnv(HETZNER)).toEqual({
			config: {
				endpoint: "https://fsn1.your-objectstorage.com",
				region: "fsn1",
				bucket: "mybucket",
				addressing: "virtual",
				checksums: "sha256",
				credentials: AWS_DOC_KEYS,
			},
			problem: null,
		});
		expect(configOf({ ...HETZNER, S3_ADDRESSING: "path", S3_CHECKSUMS: "server" })).toMatchObject({
			addressing: "path",
			checksums: "server",
		});
	});

	it("still reads the old R2_* env as R2: path style, region auto", () => {
		expect(configOf(R2)).toEqual({
			endpoint: "https://acct.r2.cloudflarestorage.com",
			region: "auto",
			bucket: "images",
			addressing: "path",
			checksums: "sha256",
			credentials: AWS_DOC_KEYS,
		});
	});

	it("prefers S3_* over R2_* when both are set", () => {
		expect(configOf({ ...R2, ...HETZNER }).endpoint).toBe("https://fsn1.your-objectstorage.com");
	});

	it("is off without env, and off with a named problem for partial or malformed S3_* env", () => {
		expect(s3ConfigFromEnv({})).toEqual({ config: null, problem: null });
		const cases: Record<string, string>[] = [
			{ ...HETZNER, S3_REGION: "" },
			{ ...HETZNER, S3_ENDPOINT: "http://fsn1.your-objectstorage.com" },
			{ ...HETZNER, S3_ENDPOINT: "https://fsn1.your-objectstorage.com/mybucket" },
			{ ...HETZNER, S3_ENDPOINT: "https://user:pw@fsn1.your-objectstorage.com" },
			{ ...HETZNER, S3_ADDRESSING: "both" },
			{ ...HETZNER, S3_CHECKSUMS: "md5" },
			{ ...HETZNER, S3_BUCKET: "My_Bucket" },
			{ ...HETZNER, S3_BUCKET: "my.bucket" },
			{ ...R2, S3_CHECKSUMS: "server" },
			{ ...HETZNER, S3_ENDPOINT: "https://x;frame-ancestors" },
			{ ...HETZNER, S3_ENDPOINT: "https://x,y" },
			{ ...R2, R2_ACCOUNT_ID: "evil.example/x" },
			{ ...R2, R2_BUCKET: "images/../x" },
		];
		for (const env of cases) {
			const { config, problem } = s3ConfigFromEnv(env);
			expect(config).toBeNull();
			expect(problem).toMatch(/^(S3|R2)_/);
			expect(problem).not.toContain(AWS_DOC_KEYS.secretAccessKey);
		}
	});

	it("allows plain http only on this machine, for a local fake store", () => {
		expect(configOf({ ...HETZNER, S3_ENDPOINT: "http://127.0.0.1:9000" }).endpoint).toBe(
			"http://127.0.0.1:9000",
		);
	});
});

describe("object URLs and the storage origin", () => {
	it("puts the bucket in the host when virtual-hosted and in the path for path style", () => {
		const hetzner = configOf(HETZNER);
		expect(objectUrl(hetzner, "uploads/abc").href).toBe(
			"https://mybucket.fsn1.your-objectstorage.com/uploads/abc",
		);
		expect(storageOrigin(hetzner)).toBe("https://mybucket.fsn1.your-objectstorage.com");
		const r2 = configOf(R2);
		expect(objectUrl(r2, "blobs/abc").href).toBe(
			"https://acct.r2.cloudflarestorage.com/images/blobs/abc",
		);
		expect(storageOrigin(r2)).toBe("https://acct.r2.cloudflarestorage.com");
	});

	it("signs the AWS documentation's virtual-hosted example to its published signature", () => {
		const aws: S3Config = {
			endpoint: "https://s3.amazonaws.com",
			region: "us-east-1",
			bucket: "examplebucket",
			addressing: "virtual",
			checksums: "sha256",
			credentials: AWS_DOC_KEYS,
		};
		const url = new URL(
			presignUrl({
				method: "GET",
				url: objectUrl(aws, "test.txt"),
				credentials: aws.credentials,
				region: aws.region,
				expiresSeconds: 86400,
				now: new Date("2013-05-24T00:00:00Z"),
			}),
		);
		expect(url.host).toBe("examplebucket.s3.amazonaws.com");
		expect(url.searchParams.get("X-Amz-Signature")).toBe(
			"aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
		);
	});

	// Vectors from an independent SigV4 presigner (Python hashlib/hmac) that
	// reproduces the AWS documentation's example above.
	it("signs a Hetzner virtual-hosted PUT with its region and the bucket's host", () => {
		vi.useFakeTimers({ now: new Date("2026-12-04T00:00:00Z") });
		const url = new URL(
			createS3Store(configOf(HETZNER)).presignPut("uploads/abc", "image/png", 10, 600),
		);
		expect(url.origin).toBe("https://mybucket.fsn1.your-objectstorage.com");
		expect(url.pathname).toBe("/uploads/abc");
		expect(url.searchParams.get("X-Amz-Credential")).toBe(
			"AKIAIOSFODNN7EXAMPLE/20261204/fsn1/s3/aws4_request",
		);
		expect(url.searchParams.get("X-Amz-Signature")).toBe(
			"002979ff2e3746aa01d04a7942acf7f720092f9df4875d58fefe5da0fc534ac1",
		);
	});

	it("signs an R2 path-style GET from the old env with region auto", async () => {
		vi.useFakeTimers({ now: new Date("2026-12-04T00:00:00Z") });
		const urls: URL[] = [];
		const fetchImpl = (async (input: string | URL | Request) => {
			urls.push(new URL(String(input)));
			return new Response(new Uint8Array([1]));
		}) as typeof fetch;
		await createS3Store(configOf(R2), fetchImpl).read("blobs/abc", 10);
		expect(urls[0].origin).toBe("https://acct.r2.cloudflarestorage.com");
		expect(urls[0].pathname).toBe("/images/blobs/abc");
		expect(urls[0].searchParams.get("X-Amz-Credential")).toBe(
			"AKIAIOSFODNN7EXAMPLE/20261204/auto/s3/aws4_request",
		);
		expect(urls[0].searchParams.get("X-Amz-Signature")).toBe(
			"4bfd1c067a4423bab921c2ca325f397c46383a3686916bf6b8047c2ea1832a8c",
		);
	});
});
