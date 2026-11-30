// @vitest-environment node

import { describe, expect, it } from "vitest";
import { canonicalQuery, EMPTY_PAYLOAD_SHA256, signV4 } from "../connectors/sigv4";

const signatureOf = (headers: Record<string, string>) =>
	/Signature=([0-9a-f]{64})$/.exec(headers.authorization ?? "")?.[1];

describe("signV4", () => {
	it("matches the AWS test suite's get-vanilla", async () => {
		const headers = await signV4(
			"GET",
			"https://example.amazonaws.com/",
			{},
			{
				accessKeyId: "AKIDEXAMPLE",
				secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
				region: "us-east-1",
				service: "service",
			},
			new Date("2015-08-30T12:36:00Z"),
		);
		expect(headers.authorization).toBe(
			"AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
		);
		expect(headers["x-amz-date"]).toBe("20150830T123600Z");
	});

	const s3 = {
		accessKeyId: "AKIAIOSFODNN7EXAMPLE",
		secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
		region: "us-east-1",
		service: "s3",
	};
	const may24 = new Date("2013-05-24T00:00:00Z");

	it("matches the S3 documentation's GET Object example", async () => {
		const headers = await signV4(
			"GET",
			"https://examplebucket.s3.amazonaws.com/test.txt",
			{ range: "bytes=0-9", "x-amz-content-sha256": EMPTY_PAYLOAD_SHA256 },
			s3,
			may24,
		);
		expect(signatureOf(headers)).toBe(
			"f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
		);
	});

	it("matches the S3 documentation's GET Bucket (list) example", async () => {
		const query = canonicalQuery({ prefix: "J", "max-keys": "2" });
		expect(query).toBe("max-keys=2&prefix=J");
		const headers = await signV4(
			"GET",
			`https://examplebucket.s3.amazonaws.com/?${query}`,
			{ "x-amz-content-sha256": EMPTY_PAYLOAD_SHA256 },
			s3,
			may24,
		);
		expect(signatureOf(headers)).toBe(
			"34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
		);
	});

	it("encodes a prefix the way SigV4 canonicalises it", () => {
		expect(canonicalQuery({ prefix: "comics/marvel (1)/" })).toBe(
			"prefix=comics%2Fmarvel%20%281%29%2F",
		);
	});
});
