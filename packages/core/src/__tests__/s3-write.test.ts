// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { S3Config } from "../connectors/config";
import {
	isKeyInsideFolder,
	MAX_WRITE_BYTES,
	parseS3WriteOp,
	s3WriteRequest,
	signS3Write,
	writeTestKey,
} from "../connectors/s3-write";
import { signV4 } from "../connectors/sigv4";

const signatureOf = (headers: Record<string, string>) =>
	/Signature=([0-9a-f]{64})$/.exec(headers.authorization ?? "")?.[1];

const CONFIG: S3Config = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "us-east-1",
	bucket: "books",
	prefix: "lesefluss",
	pathStyle: true,
	accessKeyId: "AKIAIOSFODNN7EXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
	plainHttpConfirmed: false,
};
const may24 = new Date("2013-05-24T00:00:00Z");

describe("signV4 for a write", () => {
	it("matches the S3 documentation's PUT Object example", async () => {
		const headers = await signV4(
			"PUT",
			"https://examplebucket.s3.amazonaws.com/test%24file.text",
			{
				date: "Fri, 24 May 2013 00:00:00 GMT",
				"x-amz-storage-class": "REDUCED_REDUNDANCY",
				"x-amz-content-sha256": "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
			},
			{ ...CONFIG, service: "s3" },
			may24,
			"44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
		);
		expect(signatureOf(headers)).toBe(
			"98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
		);
	});

	it("signs each op with the payload hash it sends", async () => {
		for (const op of [
			{ op: "putObject", key: "lesefluss/a.pdf", size: 10 },
			{ op: "deleteObject", key: "lesefluss/a.pdf" },
			{
				op: "completeMultipartUpload",
				key: "lesefluss/a.pdf",
				uploadId: "u1",
				parts: [{ partNumber: 1, etag: '"abc"' }],
			},
		]) {
			const request = await s3WriteRequest(CONFIG, op);
			const signed = await signS3Write(CONFIG, request, may24);
			const expected = await signV4(
				request.method,
				request.url,
				request.headers,
				{ ...CONFIG, service: "s3" },
				may24,
				request.headers["x-amz-content-sha256"],
			);
			expect(signed.authorization).toBe(expected.authorization);
			expect(signed.authorization).toContain("x-amz-content-sha256");
		}
	});
});

describe("s3WriteRequest", () => {
	it("builds every op from the connection's own bucket, never a caller's URL", async () => {
		const key = "lesefluss/Dune (1965).pdf";
		const built = async (op: Record<string, unknown>) => {
			const r = await s3WriteRequest(CONFIG, { key, ...op });
			return `${r.method} ${r.url}`;
		};
		const object = "https://s3.example.com/books/lesefluss/Dune%20%281965%29.pdf";
		expect(await built({ op: "putObject", size: 3 })).toBe(`PUT ${object}`);
		expect(await built({ op: "createMultipartUpload" })).toBe(`POST ${object}?uploads=`);
		expect(await built({ op: "uploadPart", uploadId: "a/b", partNumber: 2, size: 5 })).toBe(
			`PUT ${object}?partNumber=2&uploadId=a%2Fb`,
		);
		expect(
			await built({
				op: "completeMultipartUpload",
				uploadId: "u",
				parts: [{ partNumber: 1, etag: '"e"' }],
			}),
		).toBe(`POST ${object}?uploadId=u`);
		expect(await built({ op: "abortMultipartUpload", uploadId: "u" })).toBe(
			`DELETE ${object}?uploadId=u`,
		);
		expect(await built({ op: "deleteObject" })).toBe(`DELETE ${object}`);
	});

	it("puts the bucket in the host for a virtual-hosted connection", async () => {
		const r = await s3WriteRequest(
			{ ...CONFIG, pathStyle: false },
			{ op: "deleteObject", key: "lesefluss/a.pdf" },
		);
		expect(r.url).toBe("https://books.s3.example.com/lesefluss/a.pdf");
	});

	it("sends the Complete request's parts as XML in its body", async () => {
		const r = await s3WriteRequest(CONFIG, {
			op: "completeMultipartUpload",
			key: "lesefluss/a.pdf",
			uploadId: "u",
			parts: [
				{ partNumber: 1, etag: '"e1"' },
				{ partNumber: 2, etag: '"e2"' },
			],
		});
		expect(r.bodyText).toContain(
			'<Part><PartNumber>1</PartNumber><ETag>"e1"</ETag></Part><Part><PartNumber>2</PartNumber>',
		);
		expect(r.bodySize).toBe(new TextEncoder().encode(r.bodyText ?? "").byteLength);
		const digest = await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(r.bodyText ?? ""),
		);
		expect(r.headers["x-amz-content-sha256"]).toBe(
			[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join(""),
		);
	});

	it("stores only where no object is yet when asked, and signs that condition (LESE-413.2)", async () => {
		const key = "lesefluss/a.pdf";
		const put = await s3WriteRequest(CONFIG, { op: "putObject", key, size: 3, ifNoneMatch: true });
		const complete = await s3WriteRequest(CONFIG, {
			op: "completeMultipartUpload",
			key,
			uploadId: "u",
			parts: [{ partNumber: 1, etag: '"e1"' }],
			ifNoneMatch: true,
		});
		for (const r of [put, complete]) {
			expect(r.headers["if-none-match"]).toBe("*");
			expect((await signS3Write(CONFIG, r, may24)).authorization).toContain("if-none-match");
		}
		const plain = await s3WriteRequest(CONFIG, { op: "putObject", key, size: 3 });
		expect(plain.headers).not.toHaveProperty("if-none-match");
		await expect(
			s3WriteRequest(CONFIG, { op: "putObject", key, size: 3, ifNoneMatch: false }),
		).rejects.toThrow("E_CONNECTOR_REFUSED");
	});

	it("refuses a key outside the folder, a bad bucket or an op it does not send", async () => {
		const refused = [
			{ op: "putObject", key: "other/a.pdf", size: 1 },
			{ op: "putObject", key: "lesefluss/", size: 1 },
			{ op: "putObject", key: "lesefluss/../a.pdf", size: 1 },
			{ op: "putObject", key: "lesefluss/./a.pdf", size: 1 },
			{ op: "putObject", key: "lesefluss//a.pdf", size: 1 },
			{ op: "putObject", key: "lesefluss/a\n.pdf", size: 1 },
			{ op: "putObject", key: "lesefluss/a.pdf", size: MAX_WRITE_BYTES + 1 },
			{ op: "putObject", key: "lesefluss/a.pdf", size: 1, url: "https://evil.example/" },
			{ op: "uploadPart", key: "lesefluss/a.pdf", uploadId: "u", partNumber: 0, size: 1 },
			{ op: "copyObject", key: "lesefluss/a.pdf" },
			{ op: "deleteObjects", key: "lesefluss/a.pdf" },
			{
				op: "completeMultipartUpload",
				key: "lesefluss/a.pdf",
				uploadId: "u",
				parts: [{ partNumber: 1, etag: "</ETag><x>" }],
			},
			{
				op: "completeMultipartUpload",
				key: "lesefluss/a.pdf",
				uploadId: "u",
				parts: [
					{ partNumber: 2, etag: "a" },
					{ partNumber: 1, etag: "b" },
				],
			},
		];
		for (const op of refused) {
			await expect(s3WriteRequest(CONFIG, op), JSON.stringify(op)).rejects.toThrow(
				"E_CONNECTOR_REFUSED",
			);
		}
		for (const prefix of ["../other-bucket", "books/..", "./books"]) {
			const key = `${prefix}/a.pdf`;
			await expect(
				s3WriteRequest({ ...CONFIG, prefix }, { op: "deleteObject", key }),
				prefix,
			).rejects.toThrow("E_CONNECTOR_REFUSED");
		}
		for (const bucket of ["..", "a/b", "a?b"]) {
			await expect(
				s3WriteRequest({ ...CONFIG, bucket }, { op: "deleteObject", key: "lesefluss/a" }),
			).rejects.toThrow("E_CONNECTOR_REFUSED");
		}
	});
});

describe("keys", () => {
	it("count a key as inside only below the folder", () => {
		expect(isKeyInsideFolder("a.pdf", "")).toBe(true);
		expect(isKeyInsideFolder("x/a.pdf", "/x/")).toBe(true);
		expect(isKeyInsideFolder("xy/a.pdf", "x")).toBe(false);
		expect(isKeyInsideFolder("x", "x")).toBe(false);
		expect(isKeyInsideFolder(`x/${"é".repeat(600)}`, "x")).toBe(false);
		expect(isKeyInsideFolder("x/a\\b", "x")).toBe(false);
	});

	it("put the write test directly in the folder", () => {
		expect(writeTestKey("comics")).toBe("comics/.lesefluss-write-test");
		expect(parseS3WriteOp({ op: "deleteObject", key: writeTestKey("comics") }, "comics")).not.toBe(
			null,
		);
	});
});
