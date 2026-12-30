import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorRow } from "../../db/schema";
import type { ConnectorConfig } from "../types";

const rows = new Map<string, ConnectorRow>();
const configs = new Map<string, ConnectorConfig>();

vi.mock("../../db/queries", () => ({
	queries: { getConnectors: vi.fn(async () => [...rows.values()]) },
}));
vi.mock("../secrets", () => ({
	loadConnectorConfig: vi.fn(async (id: string) => configs.get(id) ?? null),
}));

const { connectorWrite } = await import("../connector-write");
const { canStoreBooks, probeWriteAccess, writeAccess } = await import("../write-access");
const { corsRuleFor } = await import("../web-connections");

const row = (id: string, over: Partial<ConnectorRow> = {}): ConnectorRow => ({
	id,
	kind: "s3",
	label: id,
	displayHost: "s3.example.com",
	plainHttp: false,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
	sharedBy: null,
	sharedByConnectorId: null,
	sharedByName: null,
	...over,
});

const S3: ConnectorConfig = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "auto",
	bucket: "books",
	prefix: "lesefluss",
	pathStyle: true,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "secretsecretsecret",
	plainHttpConfirmed: false,
};

type Sent = { url: string; method: string; headers: Headers; body: unknown; init: RequestInit };
let sent: Sent[] = [];

function answer(...statuses: Array<number | Error | { status: number; body: string }>) {
	const queue = [...statuses];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init: RequestInit) => {
			sent.push({
				url,
				method: init.method ?? "GET",
				headers: new Headers(init.headers),
				body: init.body,
				init,
			});
			const next = queue.shift() ?? 200;
			if (next instanceof Error) throw next;
			if (typeof next === "object") return new Response(next.body, { status: next.status });
			return new Response(next === 204 ? null : "<x/>", {
				status: next,
				headers: { etag: '"e1"' },
			});
		}),
	);
}

beforeEach(() => {
	sent = [];
	rows.clear();
	configs.clear();
	rows.set("c1", row("c1"));
	configs.set("c1", S3);
});
afterEach(() => {
	vi.unstubAllGlobals();
	localStorage.clear();
});

describe("a write to her own storage in the browser (LESE-397.1)", () => {
	it("puts the bytes at a key in the connection's folder, signed, without cookies or redirects", async () => {
		answer(200);
		const bytes = new Uint8Array([1, 2, 3]);
		const got = await connectorWrite(
			"c1",
			{ op: "putObject", key: "lesefluss/Dune.pdf", size: 3 },
			{ bytes },
		);
		expect(got).toEqual({ status: 200, etag: '"e1"', body: "<x/>" });
		expect(sent[0].url).toBe("https://s3.example.com/books/lesefluss/Dune.pdf");
		expect(sent[0].method).toBe("PUT");
		expect(sent[0].headers.get("x-amz-content-sha256")).toBe("UNSIGNED-PAYLOAD");
		expect(sent[0].headers.get("authorization")).toMatch(
			/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//,
		);
		expect(sent[0].init).toMatchObject({
			credentials: "omit",
			redirect: "error",
			cache: "no-store",
		});
		expect(new Uint8Array(await (sent[0].body as Blob).arrayBuffer())).toEqual(bytes);
	});

	it("sends the multipart trio, abort and delete with their own methods and queries", async () => {
		answer(200, 200, 200, 204, 204);
		await connectorWrite("c1", { op: "createMultipartUpload", key: "lesefluss/a.cbz" }, null);
		await connectorWrite(
			"c1",
			{ op: "uploadPart", key: "lesefluss/a.cbz", uploadId: "u1", partNumber: 1, size: 2 },
			{ bytes: new Uint8Array(2) },
		);
		await connectorWrite(
			"c1",
			{
				op: "completeMultipartUpload",
				key: "lesefluss/a.cbz",
				uploadId: "u1",
				parts: [{ partNumber: 1, etag: '"e1"' }],
			},
			null,
		);
		await connectorWrite(
			"c1",
			{ op: "abortMultipartUpload", key: "lesefluss/a.cbz", uploadId: "u1" },
			null,
		);
		await connectorWrite("c1", { op: "deleteObject", key: "lesefluss/a.cbz" }, null);
		expect(
			sent.map((s) => `${s.method} ${s.url.replace("https://s3.example.com/books/", "")}`),
		).toEqual([
			"POST lesefluss/a.cbz?uploads=",
			"PUT lesefluss/a.cbz?partNumber=1&uploadId=u1",
			"POST lesefluss/a.cbz?uploadId=u1",
			"DELETE lesefluss/a.cbz?uploadId=u1",
			"DELETE lesefluss/a.cbz",
		]);
		expect(sent[2].body).toContain("<CompleteMultipartUpload");
	});

	it("refuses, sending nothing, a key outside the folder, a body that does not fit, OPDS and shared connections", async () => {
		answer(200);
		rows.set("shared", row("shared", { sharedBy: "user-anna", sharedByName: "Anna" }));
		configs.set("shared", S3);
		rows.set("opds", row("opds", { kind: "opds" }));
		configs.set("opds", {
			kind: "opds",
			catalogUrl: "https://komga.example/opds",
			username: "u",
			password: "p",
			plainHttpConfirmed: false,
		});
		const put = (key: string, size: number) => ({ op: "putObject" as const, key, size });
		const attempts = [
			() => connectorWrite("c1", put("other/a.pdf", 1), { bytes: new Uint8Array(1) }),
			() => connectorWrite("c1", put("lesefluss/../a.pdf", 1), { bytes: new Uint8Array(1) }),
			() => connectorWrite("c1", put("lesefluss/a.pdf", 2), { bytes: new Uint8Array(1) }),
			() => connectorWrite("c1", put("lesefluss/a.pdf", 1), null),
			() =>
				connectorWrite(
					"c1",
					{ op: "deleteObject", key: "lesefluss/a.pdf" },
					{ bytes: new Uint8Array(1) },
				),
			() =>
				connectorWrite("c1", put("lesefluss/a.pdf", 1), {
					nativeFile: { path: "/data/a.pdf", offset: 0, length: 1 },
				}),
			() =>
				connectorWrite(
					"c1",
					{
						op: "putObject",
						key: "lesefluss/a.pdf",
						size: 1,
						url: "https://evil.example/",
					} as never,
					{
						bytes: new Uint8Array(1),
					},
				),
			() => connectorWrite("shared", put("lesefluss/a.pdf", 1), { bytes: new Uint8Array(1) }),
			() => connectorWrite("opds", put("lesefluss/a.pdf", 1), { bytes: new Uint8Array(1) }),
			() => connectorWrite("missing", put("lesefluss/a.pdf", 1), { bytes: new Uint8Array(1) }),
		];
		for (const attempt of attempts)
			await expect(attempt()).rejects.toMatchObject({ kind: "refused" });
		expect(sent).toEqual([]);
	});

	it("names CORS when the browser hides the answer", async () => {
		answer(new TypeError("Failed to fetch"));
		await expect(
			connectorWrite("c1", { op: "deleteObject", key: "lesefluss/a.pdf" }, null),
		).rejects.toMatchObject({ kind: "cors" });
	});

	it("widens the CORS rule with the write methods only when asked", () => {
		const read = JSON.parse(corsRuleFor("https://lesefluss.app"))[0];
		const write = JSON.parse(corsRuleFor("https://lesefluss.app", { write: true }))[0];
		expect(read.AllowedMethods).toEqual(["GET", "HEAD"]);
		expect(write.AllowedMethods).toEqual(["GET", "HEAD", "PUT", "POST", "DELETE"]);
		expect(write.AllowedHeaders).toEqual(expect.arrayContaining(["content-type", "if-none-match"]));
		expect(read.AllowedHeaders).not.toContain("if-none-match");
		expect(write.ExposeHeaders).toContain("ETag");
	});
});

describe("the storing test (LESE-397.1)", () => {
	const shelf = { id: "c1", displayHost: "s3.example.com" };

	it("stores the test file in the folder, removes it, and keeps the result on this device", async () => {
		answer(200, 204);
		expect(await probeWriteAccess(shelf)).toEqual({ ok: true, access: "store-and-remove" });
		expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([
			"PUT https://s3.example.com/books/lesefluss/.lesefluss-write-test",
			"DELETE https://s3.example.com/books/lesefluss/.lesefluss-write-test",
		]);
		expect(writeAccess.of("c1")).toBe("store-and-remove");
		expect(localStorage.getItem("lesefluss:connector-write:c1")).toBe("store-and-remove");
	});

	it("stores the test file only-if-new as moves do, and plainly over an earlier one (LESE-413.2)", async () => {
		answer(412, 200, 204);
		expect(await probeWriteAccess(shelf)).toEqual({ ok: true, access: "store-and-remove" });
		expect(sent[0]?.headers.get("if-none-match")).toBe("*");
		expect(sent[1]?.headers.get("if-none-match")).toBeNull();
		expect(sent.map((s) => s.method)).toEqual(["PUT", "PUT", "DELETE"]);
	});

	it("tells store-only and read-only apart", async () => {
		answer(200, 403);
		expect(await probeWriteAccess(shelf)).toEqual({ ok: true, access: "store-only" });
		answer(403);
		expect(await probeWriteAccess(shelf)).toEqual({ ok: true, access: "read-only" });
		expect(writeAccess.of("c1")).toBe("read-only");
	});

	it("keeps the earlier result when the browser hides the answer, and points at the write CORS rule", async () => {
		writeAccess.set("c1", "store-and-remove");
		answer(new TypeError("Failed to fetch"));
		expect(await probeWriteAccess(shelf)).toMatchObject({
			ok: false,
			part: "cors",
			corsWrite: true,
		});
		expect(writeAccess.of("c1")).toBe("store-and-remove");
	});

	it("keeps the earlier result when removing the test file fails for another reason than the key", async () => {
		writeAccess.set("c1", "store-and-remove");
		answer(200, new TypeError("Failed to fetch"));
		expect(await probeWriteAccess(shelf)).toMatchObject({
			ok: false,
			part: "cors",
			corsWrite: true,
		});
		answer(200, 500);
		expect(await probeWriteAccess(shelf)).toMatchObject({ ok: false, part: "response" });
		answer(200, { status: 403, body: "<Error><Code>SignatureDoesNotMatch</Code></Error>" });
		expect(await probeWriteAccess(shelf)).toMatchObject({ ok: false, part: "response" });
		expect(writeAccess.of("c1")).toBe("store-and-remove");
	});

	it("takes a 403 for read only only when the storage says access is denied", async () => {
		writeAccess.set("c1", "store-and-remove");
		const skewed = "<Error><Code>RequestTimeTooSkewed</Code></Error>";
		answer({ status: 403, body: skewed });
		expect(await probeWriteAccess(shelf)).toEqual({
			ok: false,
			part: "response",
			detail: "The storage answered 403 (RequestTimeTooSkewed) when storing a test file",
		});
		expect(writeAccess.of("c1")).toBe("store-and-remove");
		answer({ status: 403, body: "<Error><Code>AccessDenied</Code></Error>" });
		expect(await probeWriteAccess(shelf)).toEqual({ ok: true, access: "read-only" });
	});

	it("never tests a shared connection", async () => {
		answer(200);
		rows.set("c1", row("c1", { sharedBy: "user-anna" }));
		expect(await probeWriteAccess(shelf)).toMatchObject({ ok: false, part: "address" });
		expect(sent).toEqual([]);
	});

	it("counts only her own S3 connection set up here whose test stored a file", () => {
		const own = { kind: "s3", sharedBy: null, connectedHere: true };
		expect(canStoreBooks(own, "store-and-remove")).toBe(true);
		expect(canStoreBooks(own, "store-only")).toBe(true);
		expect(canStoreBooks(own, "read-only")).toBe(false);
		expect(canStoreBooks(own, "untested")).toBe(false);
		expect(canStoreBooks({ ...own, kind: "opds" }, "store-and-remove")).toBe(false);
		expect(canStoreBooks({ ...own, sharedBy: "user-anna" }, "store-and-remove")).toBe(false);
		expect(canStoreBooks({ ...own, connectedHere: false }, "store-and-remove")).toBe(false);
	});
});
