import { describe, expect, it, vi } from "vitest";
import type { ConnectorConfig } from "../../../../packages/core/src/connectors";
import { E_CONNECTOR_NETWORK } from "./connector-http";
import { E_CONNECTOR_REFUSED } from "./connector-store";
import { createConnectorWrite, parseWrite } from "./connector-write";
import { createKeyTestBudget, E_KEY_TEST_LIMIT } from "./key-test-budget";

const SECRET = "wJalrXUtnFEMI-K7MDENG-bPxRfiCYEXAMPLEKEY";

const s3: ConnectorConfig = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "eu-1",
	bucket: "books",
	prefix: "comics",
	pathStyle: true,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: SECRET,
	plainHttpConfirmed: false,
};
const opds: ConnectorConfig = {
	kind: "opds",
	catalogUrl: "https://komga.example/opds",
	username: "u",
	password: "p",
	plainHttpConfirmed: false,
};

type Sent = { url: string; method?: string; headers: Record<string, string>; body: unknown };

function setup(
	configs: Record<string, ConnectorConfig> = { c1: s3, o1: opds, f1: s3 },
	answer?: Response,
) {
	const sent: Sent[] = [];
	const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
		sent.push({
			url: String(url),
			method: init?.method,
			headers: Object.fromEntries(new Headers(init?.headers).entries()),
			body: init?.body,
		});
		return answer ?? new Response("", { status: 200, headers: { etag: '"e1"' } });
	}) as unknown as typeof globalThis.fetch;
	const writer = createConnectorWrite({
		config: async (id) => configs[id] ?? null,
		isShared: async (id) => id === "f1",
		fetch,
		lookup: async () => ["203.0.113.5"],
		now: () => new Date("2026-12-13T00:00:00Z"),
	});
	return { sent, writer };
}

const bytes = (n: number) => new Uint8Array(n).fill(7);

describe("desktop writes to the user's storage", () => {
	it("builds and signs a PUT into the connection's folder from the op alone", async () => {
		const { sent, writer } = setup();
		const answer = await writer.write(1, {
			connection: { id: "c1" },
			op: { op: "putObject", key: "comics/a.cbz", size: 3 },
			body: bytes(3),
		});
		expect(answer).toEqual({ status: 200, etag: '"e1"', body: "" });
		expect(sent).toHaveLength(1);
		expect(sent[0].method).toBe("PUT");
		expect(sent[0].url).toBe("https://s3.example.com/books/comics/a.cbz");
		expect(sent[0].headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
		expect(sent[0].headers["x-amz-content-sha256"]).toBe("UNSIGNED-PAYLOAD");
	});

	it("sends the multipart trio, abort and delete with the method each op names", async () => {
		const { sent, writer } = setup();
		const key = "comics/a.cbz";
		const ops = [
			{ op: { op: "createMultipartUpload", key }, body: null },
			{ op: { op: "uploadPart", key, uploadId: "u", partNumber: 1, size: 2 }, body: bytes(2) },
			{
				op: {
					op: "completeMultipartUpload",
					key,
					uploadId: "u",
					parts: [{ partNumber: 1, etag: "e" }],
				},
				body: null,
			},
			{ op: { op: "abortMultipartUpload", key, uploadId: "u" }, body: null },
			{ op: { op: "deleteObject", key }, body: null },
		];
		for (const call of ops) await writer.write(1, { connection: { id: "c1" }, ...call });
		expect(
			sent.map(
				(s) => `${s.method} ${s.url.replace("https://s3.example.com/books/comics/a.cbz", "")}`,
			),
		).toEqual([
			"POST ?uploads=",
			"PUT ?partNumber=1&uploadId=u",
			"POST ?uploadId=u",
			"DELETE ?uploadId=u",
			"DELETE ",
		]);
		expect(String(sent[2].body)).toContain("<PartNumber>1</PartNumber>");
	});

	it("refuses before sending: outside the folder, an OPDS, shared or unknown connection, a URL, a wrong body", async () => {
		const { sent, writer } = setup();
		const refused: unknown[] = [
			{
				connection: { id: "c1" },
				op: { op: "putObject", key: "other/a.cbz", size: 1 },
				body: bytes(1),
			},
			{
				connection: { id: "c1" },
				op: { op: "putObject", key: "comics/../a", size: 1 },
				body: bytes(1),
			},
			{
				connection: { id: "c1" },
				op: { op: "putObject", key: "comics/a", size: 2 },
				body: bytes(1),
			},
			{ connection: { id: "c1" }, op: { op: "deleteObject", key: "comics/a" }, body: bytes(1) },
			{ connection: { id: "c1" }, op: { op: "putObject", key: "comics/a", size: 1 }, body: null },
			{ connection: { id: "c1" }, op: { op: "copyObject", key: "comics/a" }, body: null },
			{
				connection: { id: "c1" },
				op: { op: "deleteObject", key: "comics/a", url: "https://evil.example/" },
				body: null,
			},
			{ connection: { id: "o1" }, op: { op: "deleteObject", key: "comics/a" }, body: null },
			{ connection: { id: "f1" }, op: { op: "deleteObject", key: "comics/a" }, body: null },
			{ connection: { id: "nope" }, op: { op: "deleteObject", key: "comics/a" }, body: null },
			{ connection: { draft: s3 }, op: { op: "deleteObject", key: "comics/a" }, body: null },
			{ connection: { id: "c1" }, op: { op: "deleteObject", key: "comics/a" }, body: "text" },
			null,
		];
		for (const call of refused)
			await expect(writer.write(1, call), JSON.stringify(call)).rejects.toThrow(
				E_CONNECTOR_REFUSED,
			);
		expect(sent).toHaveLength(0);
	});

	it("refuses a link-local endpoint and a plain-http one not confirmed", async () => {
		const { sent, writer } = setup({
			meta: { ...s3, endpoint: "https://169.254.169.254" },
			plain: { ...s3, endpoint: "http://nas.local:9000" },
		});
		for (const id of ["meta", "plain"])
			await expect(
				writer.write(1, {
					connection: { id },
					op: { op: "deleteObject", key: "comics/a" },
					body: null,
				}),
			).rejects.toThrow(E_CONNECTOR_REFUSED);
		expect(sent).toHaveLength(0);
	});

	it("scrubs the signing echo from an error answer and names network failures by code", async () => {
		const echo =
			"<Error><Code>SignatureDoesNotMatch</Code><AWSAccessKeyId>AKIDEXAMPLE</AWSAccessKeyId></Error>";
		const { writer } = setup(undefined, new Response(echo, { status: 403 }));
		const answer = await writer.write(1, {
			connection: { id: "c1" },
			op: { op: "deleteObject", key: "comics/a" },
			body: null,
		});
		expect(answer.status).toBe(403);
		expect(answer.body).toContain("SignatureDoesNotMatch");
		expect(answer.body).not.toContain("AKIDEXAMPLE");

		const failing = createConnectorWrite({
			config: async () => s3,
			isShared: async () => false,
			fetch: (async () => {
				throw new TypeError("socket hang up");
			}) as unknown as typeof fetch,
			lookup: async () => ["203.0.113.5"],
		});
		await expect(
			failing.write(1, {
				connection: { id: "c1" },
				op: { op: "deleteObject", key: "comics/a" },
				body: null,
			}),
		).rejects.toThrow(E_CONNECTOR_NETWORK);
	});

	it("counts a just-saved connection's first write as a key test", async () => {
		const budget = createKeyTestBudget(() => 0);
		while (budget.take()) {}
		const untestedIds = new Set(["c1"]);
		const writer = createConnectorWrite({
			config: async () => s3,
			isShared: async () => false,
			fetch: vi.fn() as unknown as typeof fetch,
			lookup: async () => [],
			draftTests: budget,
			untestedIds,
		});
		await expect(
			writer.write(1, {
				connection: { id: "c1" },
				op: { op: "deleteObject", key: "comics/a" },
				body: null,
			}),
		).rejects.toThrow(E_KEY_TEST_LIMIT);
	});

	it("parses only an id connection and a byte body", () => {
		expect(parseWrite({ connection: { id: "c1" }, op: {}, body: null })).not.toBeNull();
		expect(parseWrite({ connection: { id: 1 }, op: {}, body: null })).toBeNull();
		expect(parseWrite({ connection: { id: "c1" }, op: {}, body: [1, 2] })).toBeNull();
	});
});
