// @vitest-environment node
import { describe, expect, test } from "vitest";
import { presignUrl } from "./sigv4";

// The presigned-URL example of the AWS S3 SigV4 documentation
// (https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html).
const EXAMPLE = {
	credentials: {
		accessKeyId: "AKIAIOSFODNN7EXAMPLE",
		secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
	},
	region: "us-east-1",
	now: new Date("2013-05-24T00:00:00Z"),
	expiresSeconds: 86400,
};

describe("presignUrl", () => {
	test("matches the AWS documentation's example signature", () => {
		const url = new URL(
			presignUrl({
				...EXAMPLE,
				method: "GET",
				url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
			}),
		);
		expect(url.searchParams.get("X-Amz-Signature")).toBe(
			"aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
		);
		expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
		expect(url.searchParams.get("X-Amz-Credential")).toBe(
			"AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request",
		);
	});

	test("signs the given headers and query, so a changed one breaks the signature", () => {
		const base = {
			...EXAMPLE,
			method: "PUT" as const,
			url: new URL("https://examplebucket.s3.amazonaws.com/uploads/abc"),
		};
		const signed = new URL(
			presignUrl({
				...base,
				signedHeaders: { "Content-Type": "image/png", "Content-Length": "10" },
			}),
		);
		expect(signed.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
		const otherLength = new URL(
			presignUrl({
				...base,
				signedHeaders: { "Content-Type": "image/png", "Content-Length": "11" },
			}),
		);
		expect(otherLength.searchParams.get("X-Amz-Signature")).not.toBe(
			signed.searchParams.get("X-Amz-Signature"),
		);
		const withQuery = new URL(
			presignUrl({ ...base, query: { "response-content-type": "image/png" } }),
		);
		expect(withQuery.searchParams.get("response-content-type")).toBe("image/png");
	});
});
