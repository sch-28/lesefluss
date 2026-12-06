import {
	checkAddress,
	normalizePrefix,
	plainHttpHostOf,
	s3ListUrl,
} from "@lesefluss/core/connectors";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redactAddresses, redactDeep, redactLocator, registerSecret } from "../../../utils/redact";
import { connectionLabel, draftProblem, isPlainHttp } from "../connections";
import { ConnectorHttpError, connectorRequest, isSchemeAllowed } from "../connector-http";
import { testOpds } from "../opds";
import { describeS3Answer, testS3 } from "../s3";
import { secretsOf } from "../secrets";
import type { OpdsConfig, S3Config } from "../types";

const s3: S3Config = {
	kind: "s3",
	endpoint: "https://acc.r2.cloudflarestorage.com",
	region: "auto",
	bucket: "comics",
	prefix: "",
	pathStyle: false,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
	plainHttpConfirmed: false,
};

const opds: OpdsConfig = {
	kind: "opds",
	catalogUrl: "https://komga.example/opds/v1.2/catalog",
	username: "jan",
	password: "hunter2-long",
	plainHttpConfirmed: false,
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("addresses", () => {
	it("takes https and http, refuses other schemes and credentials in the address", () => {
		expect(checkAddress("https://a.example").ok).toBe(true);
		expect(checkAddress("http://nas.local:8080")).toMatchObject({ ok: true, plainHttp: true });
		expect(checkAddress("ftp://a.example").ok).toBe(false);
		expect(checkAddress("https://u:p@a.example").ok).toBe(false);
		expect(checkAddress("not a url").ok).toBe(false);
	});

	it("sends https always, plain http only when confirmed, never userinfo", () => {
		expect(isSchemeAllowed("https://a.example/x", null)).toBe(true);
		expect(isSchemeAllowed("http://a.example/x", null)).toBe(false);
		expect(isSchemeAllowed("http://a.example/x", "a.example")).toBe(true);
		expect(isSchemeAllowed("http://A.example:8080/x", "a.example")).toBe(true);
		expect(isSchemeAllowed("http://other.example/x", "a.example")).toBe(false);
		expect(isSchemeAllowed("https://u:p@a.example/x", "a.example")).toBe(false);
		expect(isSchemeAllowed("file:///etc/passwd", "a.example")).toBe(false);
	});

	it("refuses an unconfirmed http request before anything is sent", async () => {
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		await expect(
			connectorRequest({
				url: "http://a.example",
				method: "GET",
				headers: {},
				connection: { id: "c1" },
				plainHttpHost: null,
			}),
		).rejects.toBeInstanceOf(ConnectorHttpError);
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("drafts", () => {
	it("needs the plain-http confirm before an http connection saves", () => {
		const http = { ...s3, endpoint: "http://nas.local:9000", pathStyle: true };
		expect(isPlainHttp(http)).toBe(true);
		expect(draftProblem(http)?.detail).toMatch(/plain http/);
		expect(draftProblem({ ...http, plainHttpConfirmed: true })).toBeNull();
		expect(isPlainHttp(s3)).toBe(false);
		expect(draftProblem(s3)).toBeNull();
	});

	it("names the field that is missing", () => {
		expect(draftProblem({ ...s3, bucket: "X" })).toMatchObject({
			part: "bucket",
			detail: expect.stringMatching(/Bucket/),
		});
		expect(draftProblem({ ...s3, secretAccessKey: "" })).toMatchObject({
			part: "credentials",
			detail: expect.stringMatching(/secret/),
		});
		expect(draftProblem({ ...s3, endpoint: "https://a.example/books" })).toMatchObject({
			part: "address",
			detail: expect.stringMatching(/without a path/),
		});
		expect(draftProblem({ ...opds, username: "" })).toMatchObject({
			part: "credentials",
			detail: expect.stringMatching(/name/),
		});
	});

	it("labels by the host when no label is given, and never syncs a credential in one", () => {
		expect(connectionLabel("", s3)).toBe("comics.acc.r2.cloudflarestorage.com");
		expect(connectionLabel("  ", { ...s3, pathStyle: true })).toBe("acc.r2.cloudflarestorage.com");
		expect(connectionLabel("x".repeat(60), s3)).toHaveLength(40);
		expect(connectionLabel("https://u:pw@a.example", opds)).toBe("https://a.example");
		expect(connectionLabel(`Comics ${s3.secretAccessKey}`, s3)).toBe("Comics");
	});
});

describe("redaction", () => {
	it("strips userinfo, signatures, auth headers and password fields", () => {
		expect(redactLocator("GET https://jan:pw@nas.local/x failed")).toBe(
			"GET https://nas.local/x failed",
		);
		expect(redactLocator("https://b.example/k?X-Amz-Signature=abc&X-Amz-Credential=AKID%2F")).toBe(
			"https://b.example/k?X-Amz-Signature=[redacted]&X-Amz-Credential=[redacted]",
		);
		expect(redactLocator("Authorization: AWS4-HMAC-SHA256 Credential=AKID/x")).not.toMatch(/AKID/);
		expect(redactLocator('{"password":"hunter2"}')).toBe('{"password":"[redacted]"}');
		expect(redactLocator("Basic amFuOnB3MTIzNDU2")).toBe("Basic [redacted]");
		expect(redactLocator("https://k.example/opds?apikey=0123456789abcdef")).toBe(
			"https://k.example/opds?apikey=[redacted]",
		);
	});

	it("leaves ordinary text alone", () => {
		expect(redactLocator("Basic Economics saved")).toBe("Basic Economics saved");
		expect(redactLocator("Opened https://example.com/a?b=c")).toBe(
			"Opened https://example.com/a?b=c",
		);
		expect(redactAddresses("Added The Secret: A Novel")).toBe("Added The Secret: A Novel");
		expect(redactAddresses("Could not open https://u:p@h.example/x")).toBe(
			"Could not open https://h.example/x",
		);
	});

	it("scrubs a registered secret wherever it is quoted", () => {
		registerSecret("s3cr3t-value-xyz");
		expect(redactLocator("server said: bad key s3cr3t-value-xyz")).toBe(
			"server said: bad key [redacted]",
		);
		registerSecret("abc");
		expect(redactLocator("abc")).toBe("abc");
		const kavita = { ...opds, catalogUrl: "https://k.example/api/opds/0f1e2d3c4b5a69788796a5b4" };
		expect(secretsOf(kavita)).toContain("0f1e2d3c4b5a69788796a5b4");
		expect(secretsOf(opds)).not.toContain("catalog");
	});

	it("goes through nested values and blanks sensitive keys", () => {
		expect(
			redactDeep({ a: ["https://u:p@h.example"], nested: { secretAccessKey: "x", n: 3 } }),
		).toEqual({ a: ["https://h.example"], nested: { secretAccessKey: "[redacted]", n: 3 } });
		expect(redactDeep({ tokenizer: "v2", accessToken: "abc" })).toEqual({
			tokenizer: "v2",
			accessToken: "[redacted]",
		});
		const deep = { a: { b: { c: { d: { e: { f: { g: "https://u:p@h.example" } } } } } } };
		expect(JSON.stringify(redactDeep(deep))).not.toMatch(/u:p@/);
	});
});

describe("S3", () => {
	it("lists one key, virtual-hosted or path-style, under the folder", () => {
		expect(s3ListUrl(s3)).toBe(
			"https://comics.acc.r2.cloudflarestorage.com/?list-type=2&max-keys=1",
		);
		expect(s3ListUrl({ ...s3, pathStyle: true, prefix: "/marvel/" })).toBe(
			"https://acc.r2.cloudflarestorage.com/comics?list-type=2&max-keys=1&prefix=marvel%2F",
		);
		expect(normalizePrefix(" /a/b/ ")).toBe("a/b/");
	});

	it.each([
		["http://192.168.1.20:9000", "http://192.168.1.20:9000/comics?list-type=2&max-keys=1"],
		["http://[::1]:9000", "http://[::1]:9000/comics?list-type=2&max-keys=1"],
		["http://LOCALHOST:9000", "http://localhost:9000/comics?list-type=2&max-keys=1"],
	])("names the bucket in the path for %s, even with path-style off", (endpoint, url) => {
		expect(s3ListUrl({ ...s3, endpoint, pathStyle: false })).toBe(url);
	});

	it("keeps a host name that only looks like an address virtual-hosted", () => {
		expect(s3ListUrl({ ...s3, endpoint: "https://10.0.0.1.nip.io" })).toBe(
			"https://comics.10.0.0.1.nip.io/?list-type=2&max-keys=1",
		);
	});

	it("says which part failed", () => {
		const noHeaders = { contentType: null, contentLength: null, location: null };
		const answer = (status: number, code?: string, body?: string, location: string | null = null) =>
			describeS3Answer(
				{
					status,
					body: body ?? (code ? `<Error><Code>${code}</Code></Error>` : ""),
					truncated: false,
					headers: { ...noHeaders, location },
				},
				s3,
			);
		expect(
			answer(200, undefined, "<ListBucketResult><KeyCount>0</KeyCount></ListBucketResult>"),
		).toMatchObject({ ok: true, detail: expect.stringMatching(/empty/) });
		expect(answer(200, undefined, "<html>Welcome</html>")).toMatchObject({
			ok: false,
			part: "address",
		});
		expect(answer(301, undefined, "", "https://eu.example.com/")).toMatchObject({
			part: "address",
			detail: expect.stringMatching(/eu\.example\.com/),
		});
		expect(answer(301, undefined, "", "/elsewhere")).toMatchObject({
			detail: expect.stringMatching(/comics\.acc\.r2\.cloudflarestorage\.com/),
		});
		expect(answer(301, "PermanentRedirect")).toMatchObject({
			detail: "Wrong region for this bucket",
		});
		expect(answer(403, "InvalidAccessKeyId")).toMatchObject({ part: "credentials" });
		expect(answer(403, "SignatureDoesNotMatch")).toMatchObject({ part: "credentials" });
		expect(answer(403, "AccessDenied")).toMatchObject({ part: "permission" });
		expect(answer(404, "NoSuchBucket")).toMatchObject({ part: "bucket" });
		expect(answer(400, "AuthorizationHeaderMalformed")).toMatchObject({ part: "address" });
		expect(answer(500)).toMatchObject({ part: "response" });
	});

	it("sends one signed GET and reads the listing", async () => {
		const fetch = vi.fn(
			async () => new Response("<ListBucketResult><KeyCount>1</KeyCount></ListBucketResult>"),
		);
		vi.stubGlobal("fetch", fetch);
		expect(await testS3(s3)).toEqual({ ok: true, detail: "Can read comics/" });
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(s3ListUrl(s3));
		expect(init.method).toBe("GET");
		expect((init.headers as Record<string, string>).authorization).toMatch(/^AWS4-HMAC-SHA256/);
	});

	it("tells an unreadable answer apart in the browser", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))),
		);
		expect(await testS3(s3)).toMatchObject({ ok: false, part: "cors" });
	});
});

describe("confirmed plain http", () => {
	it("binds to the saved address host only", () => {
		expect(plainHttpHostOf({ ...opds, catalogUrl: "http://nas.local:8080/opds" })).toBeNull();
		expect(
			plainHttpHostOf({
				...opds,
				catalogUrl: "http://NAS.local:8080/opds",
				plainHttpConfirmed: true,
			}),
		).toBe("nas.local");
		expect(plainHttpHostOf({ ...opds, plainHttpConfirmed: true })).toBeNull();
		const http = { ...s3, endpoint: "http://nas.local:9000", plainHttpConfirmed: true };
		expect(plainHttpHostOf({ ...http, pathStyle: true })).toBe("nas.local");
		expect(plainHttpHostOf(http)).toBe("comics.nas.local");
		expect(plainHttpHostOf({ ...http, endpoint: "http://192.168.1.20:9000" })).toBe("192.168.1.20");
	});

	it("sends an OPDS request over http once confirmed", async () => {
		const fetch = vi.fn(async () => new Response("<feed><title>NAS</title></feed>"));
		vi.stubGlobal("fetch", fetch);
		const config = { ...opds, catalogUrl: "http://nas.local:8080/opds", plainHttpConfirmed: true };
		expect(await testOpds(config)).toEqual({ ok: true, detail: "Can read NAS" });
		expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe("http://nas.local:8080/opds");
	});

	it("sends an S3 request over http once confirmed", async () => {
		const fetch = vi.fn(
			async () => new Response("<ListBucketResult><KeyCount>1</KeyCount></ListBucketResult>"),
		);
		vi.stubGlobal("fetch", fetch);
		for (const pathStyle of [true, false]) {
			const config = {
				...s3,
				endpoint: "http://nas.local:9000",
				pathStyle,
				plainHttpConfirmed: true,
			};
			expect(await testS3(config)).toMatchObject({ ok: true });
		}
		expect(fetch).toHaveBeenCalledTimes(2);
	});
});

describe("OPDS", () => {
	it("reads the catalog title with basic auth", async () => {
		const fetch = vi.fn(
			async () =>
				new Response('<feed xmlns="http://www.w3.org/2005/Atom"><title>Komga</title></feed>'),
		);
		vi.stubGlobal("fetch", fetch);
		expect(await testOpds(opds)).toEqual({ ok: true, detail: "Can read Komga" });
		const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect((init.headers as Record<string, string>).authorization).toMatch(/^Basic /);
	});

	it("says which part failed", async () => {
		const respond = (status: number, body = "") =>
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => new Response(body, { status })),
			);
		respond(401);
		expect(await testOpds(opds)).toMatchObject({ part: "credentials" });
		respond(403);
		expect(await testOpds(opds)).toMatchObject({ part: "permission" });
		respond(200, "<html>a login page</html>");
		expect(await testOpds(opds)).toMatchObject({ part: "address" });
	});
});
