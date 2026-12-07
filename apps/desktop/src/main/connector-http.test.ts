import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorConfig } from "../../../../packages/core/src/connectors";
import { createCheckedFetch } from "./connector-fetch";
import {
	createConnectorHttp,
	draftUrlAllowed,
	E_CONNECTOR_NETWORK,
	isLinkLocalAddress,
	scrubErrorBody,
	urlAllowed,
} from "./connector-http";
import {
	createConnectorStore,
	E_CONNECTOR_CONFIG,
	E_CONNECTOR_REFUSED,
	isConnectorKey,
} from "./connector-store";
import { createKeyTestBudget, E_KEY_TEST_LIMIT, KEY_TESTS_PER_WINDOW } from "./key-test-budget";
import { isSecretKey } from "./secret-keys";
import { type Cipher, createSecretStore, KEYRING_REQUIRED } from "./secret-store";

const SECRET = "wJalrXUtnFEMI-K7MDENG-bPxRfiCYEXAMPLEKEY";
const PASSWORD = "hunter2-catalog-password";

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
const vhost: ConnectorConfig = { ...s3, pathStyle: false };
const opds: ConnectorConfig = {
	kind: "opds",
	catalogUrl: "https://komga.example.com/opds/v1.2/catalog",
	username: "reader",
	password: PASSWORD,
	plainHttpConfirmed: false,
};
const plainOpds: ConnectorConfig = {
	...opds,
	catalogUrl: "http://nas.local:8080/opds",
	plainHttpConfirmed: true,
};

const PUBLIC_ADDRESS = "203.0.113.10";
const resolvesTo: Record<string, string[]> = {};
const lookup = vi.fn(async (hostname: string) => resolvesTo[hostname] ?? [PUBLIC_ADDRESS]);
afterEach(() => {
	for (const host of Object.keys(resolvesTo)) delete resolvesTo[host];
	lookup.mockClear();
});

const LIST = "https://s3.example.com/books?list-type=2&prefix=comics%2F";
const OBJECT = "https://s3.example.com/books/comics/a.cbz";
const DRAFT_LIST = "https://s3.example.com/books?list-type=2&max-keys=1&prefix=comics%2F";

function answer(status: number, chunks: Uint8Array[] = [], headers: Record<string, string> = {}) {
	const state = { pulled: 0, cancelled: false };
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			const next = chunks[state.pulled++];
			if (next) controller.enqueue(next);
			else controller.close();
		},
		cancel() {
			state.cancelled = true;
		},
	});
	return { state, response: new Response(status === 204 ? null : body, { status, headers }) };
}

function setup(
	configs: Record<string, ConnectorConfig>,
	respond?: () => Response,
	draftTests?: ReturnType<typeof createKeyTestBudget>,
	untestedIds?: Set<string>,
) {
	const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
		respond ? respond() : answer(200, [new TextEncoder().encode("ok")]).response,
	);
	const http = createConnectorHttp({
		config: async (id) => configs[id] ?? null,
		fetch: fetch as unknown as typeof globalThis.fetch,
		lookup,
		now: () => new Date("2026-11-30T12:00:00Z"),
		draftTests,
		untestedIds,
	});
	return { http, fetch };
}

let seq = 0;
function call(overrides: Record<string, unknown> = {}) {
	return {
		stream: `s${++seq}`,
		connection: { id: "c1" },
		url: LIST,
		method: "GET",
		kind: "text",
		accept: null,
		range: null,
		maxBytes: 1000,
		...overrides,
	};
}

async function refused(promise: Promise<unknown>) {
	await expect(promise).rejects.toThrow(new Error(E_CONNECTOR_REFUSED));
}

describe("which URLs main signs for a connection", () => {
	it("allows a path-style bucket's listing and objects inside the connection's folder", () => {
		expect(urlAllowed(LIST, s3)).not.toBeNull();
		expect(urlAllowed(OBJECT, s3)).not.toBeNull();
		expect(urlAllowed("https://s3.example.com/books/comics/sub/b%20c.cbz", s3)).not.toBeNull();
	});

	it("allows a virtual-hosted bucket on its own host only", () => {
		expect(
			urlAllowed("https://books.s3.example.com/?list-type=2&prefix=comics%2F", vhost),
		).not.toBeNull();
		expect(urlAllowed("https://books.s3.example.com/comics/a.cbz", vhost)).not.toBeNull();
		expect(urlAllowed("https://s3.example.com/books/comics/a.cbz", vhost)).toBeNull();
	});

	it("signs path-style URLs for an IP endpoint even with path-style off, as the app builds them", () => {
		const minio: ConnectorConfig = {
			...vhost,
			endpoint: "https://192.168.1.20:9000",
		};
		expect(urlAllowed("https://192.168.1.20:9000/books/comics/a.cbz", minio)).not.toBeNull();
		expect(urlAllowed("https://192.168.1.20:9000/other/comics/a.cbz", minio)).toBeNull();
	});

	it("refuses another host, another bucket, or a key outside the folder", () => {
		expect(urlAllowed("https://evil.example.com/books/comics/a.cbz", s3)).toBeNull();
		expect(urlAllowed("https://s3.example.com/other/comics/a.cbz", s3)).toBeNull();
		expect(urlAllowed("https://s3.example.com/books/private/a.cbz", s3)).toBeNull();
		expect(urlAllowed("https://s3.example.com/books/comics/%2E%2E/private/a", s3)).toBeNull();
		expect(urlAllowed("https://s3.example.com/books/comics/..%2Fprivate", s3)).toBeNull();
		expect(urlAllowed("https://s3.example.com/books?list-type=2&prefix=private%2F", s3)).toBeNull();
		expect(urlAllowed("https://s3.example.com/books?list-type=2", s3)).toBeNull();
		expect(urlAllowed("https://s3.example.com/books?acl", s3)).toBeNull();
		expect(urlAllowed(`${OBJECT}?x-id=GetObject`, s3)).toBeNull();
	});

	it("keeps an OPDS connection on its catalog's origin", () => {
		expect(urlAllowed("https://komga.example.com/opds/v1.2/series/1", opds)).not.toBeNull();
		expect(urlAllowed("https://komga.example.com:8443/opds", opds)).toBeNull();
		expect(urlAllowed("https://cdn.example.com/opds/1.cbz", opds)).toBeNull();
		expect(urlAllowed("http://komga.example.com/opds", opds)).toBeNull();
	});

	it("refuses a prefix given twice, which a server may read as the last one", () => {
		expect(
			urlAllowed("https://s3.example.com/books?list-type=2&prefix=comics%2F&prefix=private%2F", s3),
		).toBeNull();
	});

	it("refuses the link-local range where cloud metadata services live", () => {
		const local = (endpoint: string): ConnectorConfig => ({
			...s3,
			endpoint,
			plainHttpConfirmed: true,
		});
		expect(
			urlAllowed("http://169.254.169.254/books/comics/a", local("http://169.254.169.254")),
		).toBeNull();
		expect(urlAllowed("http://[fe80::1]/books/comics/a", local("http://[fe80::1]"))).toBeNull();
		const mapped = "http://[::ffff:169.254.169.254]";
		expect(urlAllowed(`${mapped}/books/comics/a`, local(mapped))).toBeNull();
		const awsV6 = "https://[fd00:ec2::254]";
		expect(urlAllowed(`${awsV6}/books/comics/a`, local(awsV6))).toBeNull();
	});

	it("refuses an S3 connection over plain http without the confirmed warning", () => {
		const http = { ...s3, endpoint: "http://192.168.1.20:9000" };
		expect(urlAllowed("http://192.168.1.20:9000/books/comics/a.cbz", http)).toBeNull();
		expect(
			urlAllowed("http://books.192.168.1.20:9000/comics/a.cbz", { ...http, pathStyle: false }),
		).toBeNull();
		expect(
			urlAllowed("http://192.168.1.20:9000/books/comics/a.cbz", {
				...http,
				plainHttpConfirmed: true,
			}),
		).not.toBeNull();
	});

	it("lets an unsaved draft make only Test connection's one request", () => {
		expect(draftUrlAllowed(DRAFT_LIST, s3)).not.toBeNull();
		expect(
			draftUrlAllowed("https://s3.example.com/books?list-type=2&max-keys=1", { ...s3, prefix: "" }),
		).not.toBeNull();
		expect(draftUrlAllowed(LIST, s3)).toBeNull();
		expect(draftUrlAllowed(OBJECT, s3)).toBeNull();
		expect(draftUrlAllowed(`${DRAFT_LIST}&continuation-token=x`, s3)).toBeNull();
		expect(draftUrlAllowed(`${DRAFT_LIST}&delimiter=%2F`, s3)).toBeNull();
		expect(
			draftUrlAllowed(
				"https://s3.example.com/books?list-type=2&max-keys=1&prefix=comics%2Fsub%2F",
				s3,
			),
		).toBeNull();
		expect(
			draftUrlAllowed(
				"https://s3.example.com/books?list-type=2&max-keys=1000&prefix=comics%2F",
				s3,
			),
		).toBeNull();
		expect(draftUrlAllowed(opds.catalogUrl, opds)).not.toBeNull();
		expect(draftUrlAllowed("https://komga.example.com/opds/v1.2/series/1", opds)).toBeNull();
	});

	it("refuses a name or password in the URL, and a fragment", () => {
		expect(urlAllowed("https://user:pw@komga.example.com/opds", opds)).toBeNull();
		expect(urlAllowed("https://komga.example.com/opds#x", opds)).toBeNull();
	});

	it("sends plain http only for a connection saved with the http warning confirmed", () => {
		expect(urlAllowed("http://nas.local:8080/opds/1", plainOpds)).not.toBeNull();
		expect(
			urlAllowed("http://nas.local:8080/opds/1", { ...plainOpds, plainHttpConfirmed: false }),
		).toBeNull();
		expect(urlAllowed("http://other.local:8080/opds/1", plainOpds)).toBeNull();
	});
});

describe("requests from the page", () => {
	it("signs an S3 request in main with the stored keys", async () => {
		const { http, fetch } = setup({ c1: s3 });
		await http.open(1, call());
		const [url, init] = fetch.mock.calls[0];
		expect(url).toBe(new URL(LIST).href);
		const headers = init?.headers as Record<string, string>;
		expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
		expect(headers["x-amz-date"]).toBe("20261130T120000Z");
		expect(init?.redirect).toBe("manual");
		expect(init?.credentials).toBe("omit");
	});

	it("adds an OPDS password in main and takes only the accept header from the page", async () => {
		const { http, fetch } = setup({ c1: opds });
		await http.open(
			1,
			call({
				url: "https://komga.example.com/opds/v1.2/catalog",
				accept: "application/atom+xml",
				headers: { authorization: "Bearer page", cookie: "x" },
			}),
		);
		const headers = fetch.mock.calls[0][1]?.headers as Record<string, string>;
		expect(Object.keys(headers).sort()).toEqual(["accept", "authorization"]);
		expect(headers.authorization).toBe(`Basic ${btoa(`reader:${PASSWORD}`)}`);
	});

	it("asks for a range and the stored bytes, not a compressed answer", async () => {
		const { http, fetch } = setup({ c1: s3 });
		await http.open(
			1,
			call({ url: OBJECT, kind: "bytes", range: { offset: 10, length: 5 }, maxBytes: 6 }),
		);
		const headers = fetch.mock.calls[0][1]?.headers as Record<string, string>;
		expect(headers.range).toBe("bytes=10-14");
		expect(headers["accept-encoding"]).toBe("identity");
	});

	it("refuses a connection this computer does not have, before any request", async () => {
		const { http, fetch } = setup({});
		await refused(http.open(1, call()));
		expect(fetch).not.toHaveBeenCalled();
	});

	it("refuses a URL outside the connection, before any request", async () => {
		const { http, fetch } = setup({ c1: s3 });
		await refused(http.open(1, call({ url: "https://attacker.example.com/books?list-type=2" })));
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([
		["another method", { method: "POST" }],
		["a HEAD of bytes", { method: "HEAD", kind: "bytes" }],
		["an unknown kind", { kind: "stream" }],
		["a header split in accept", { accept: "text/xml\r\nauthorization: x" }],
		["a range on a text read", { range: { offset: 0, length: 10 } }],
		["a negative range", { kind: "bytes", range: { offset: -1, length: 10 } }],
		["an empty range", { kind: "bytes", range: { offset: 0, length: 0 } }],
		["a range past 64 MB", { kind: "bytes", range: { offset: 0, length: 64 * 1024 * 1024 + 1 } }],
		["more text than a listing", { maxBytes: 4_000_002 }],
		["a whole file past every import cap", { kind: "file", maxBytes: 1536 * 1024 * 1024 + 2 }],
		["no byte count", { maxBytes: 0 }],
		["a stream name with a path", { stream: "../x" }],
		["a connection by neither id nor draft", { connection: { url: "x" } }],
		["a draft reading a file", { connection: { draft: s3 }, kind: "file", url: OBJECT }],
		["a draft that is no connection", { connection: { draft: { kind: "s3" } } }],
	])("refuses %s", async (_name, overrides) => {
		const { http, fetch } = setup({ c1: s3 });
		await refused(http.open(1, call(overrides)));
		expect(fetch).not.toHaveBeenCalled();
	});

	it("tests an unsaved draft with its own keys, one listing", async () => {
		const { http, fetch } = setup({});
		await http.open(1, call({ connection: { draft: s3 }, url: DRAFT_LIST }));
		expect(fetch).toHaveBeenCalledOnce();
		const headers = fetch.mock.calls[0][1]?.headers as Record<string, string>;
		expect(headers.authorization).toMatch(/Credential=AKIDEXAMPLE\//);
	});

	it("takes a draft's Test connection from the key-test budget pairing shares (LESE-391)", async () => {
		const budget = createKeyTestBudget(() => 0);
		for (let i = 1; i < KEY_TESTS_PER_WINDOW; i++) expect(budget.take()).toBe(true);
		const { http, fetch } = setup({ c1: s3 }, undefined, budget);
		await http.open(1, call({ stream: "t1", connection: { draft: s3 }, url: DRAFT_LIST }));
		await expect(
			http.open(1, call({ stream: "t2", connection: { draft: s3 }, url: DRAFT_LIST })),
		).rejects.toThrow(new Error(E_KEY_TEST_LIMIT));
		expect(fetch).toHaveBeenCalledOnce();
		await http.open(1, call({ stream: "t3" }));
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(budget.take()).toBe(false);
	});

	it("takes a just-saved connection's first open from the same budget, so save-then-open is no free key test (LESE-391)", async () => {
		const budget = createKeyTestBudget(() => 0);
		for (let i = 1; i < KEY_TESTS_PER_WINDOW; i++) expect(budget.take()).toBe(true);
		const untested = new Set(["c1", "c2"]);
		const { http, fetch } = setup({ c1: s3, c2: s3 }, undefined, budget, untested);
		await http.open(1, call({ stream: "s1" }));
		await http.open(1, call({ stream: "s2" }));
		await expect(http.open(1, call({ stream: "s3", connection: { id: "c2" } }))).rejects.toThrow(
			new Error(E_KEY_TEST_LIMIT),
		);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect([...untested]).toEqual(["c2"]);
	});

	it("refuses a draft aimed past its one listing, before any request", async () => {
		const { http, fetch } = setup({});
		await refused(http.open(1, call({ connection: { draft: s3 }, url: OBJECT })));
		await refused(
			http.open(
				1,
				call({ connection: { draft: { ...s3, endpoint: "https://evil.example.com" } } }),
			),
		);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("reads an error answer's cause past a small ranged read's byte count", async () => {
		const xml = new TextEncoder().encode(
			`<Error><Code>SignatureDoesNotMatch</Code>${"x".repeat(300)}</Error>`,
		);
		const { http } = setup({ c1: s3 }, () => answer(403, [xml]).response);
		await http.open(
			1,
			call({
				stream: "err",
				url: OBJECT,
				kind: "bytes",
				range: { offset: 0, length: 4 },
				maxBytes: 5,
			}),
		);
		const chunk = await http.read(1, "err");
		expect(chunk?.length).toBe(xml.length);
	});

	it("keeps the access key id and the signing input of an S3 error answer in main", async () => {
		const xml = new TextEncoder().encode(
			"<Error><Code>SignatureDoesNotMatch</Code><Message>The signature does not match</Message>" +
				"<AWSAccessKeyId>AKIDSTORED</AWSAccessKeyId><StringToSign>AWS4-HMAC-SHA256\n20261130</StringToSign>" +
				"<SignatureProvided>abc</SignatureProvided><CanonicalRequest>GET\n/b/a.cbz</CanonicalRequest></Error>",
		);
		const { http } = setup({ c1: s3 }, () => answer(403, [xml]).response);
		const head = await http.open(1, call({ stream: "err", url: OBJECT }));
		const body = new TextDecoder().decode((await http.read(1, "err")) ?? new Uint8Array());
		expect(body).toBe(
			"<Error><Code>SignatureDoesNotMatch</Code><Message>The signature does not match</Message></Error>",
		);
		expect(head.contentLength).toBe(String(body.length));
		expect(await http.read(1, "err")).toBeNull();
	});

	it("keeps a signing echo split across reads or cut at the size cap in main", async () => {
		const encode = (text: string) => new TextEncoder().encode(text);
		const { http } = setup(
			{ c1: s3 },
			() =>
				answer(403, [
					encode("<Error><Code>AccessDenied</Code><AWSAccessKey"),
					encode("Id>AKIDSTORED</AWSAccessKeyId></Error>"),
				]).response,
		);
		await http.open(1, call({ stream: "err", url: OBJECT }));
		expect(new TextDecoder().decode((await http.read(1, "err")) ?? new Uint8Array())).toBe(
			"<Error><Code>AccessDenied</Code></Error>",
		);
		const cut = scrubErrorBody(
			encode("<Error><Code>x</Code><StringToSign>AWS4-HMAC-SHA256\nAKIDSTORED"),
		);
		expect(new TextDecoder().decode(cut)).toBe("<Error><Code>x</Code>");
	});

	it("hands a redirect back as it is and never follows it", async () => {
		const { http, fetch } = setup(
			{ c1: opds },
			() => answer(302, [], { location: "http://evil.example.com/steal" }).response,
		);
		const head = await http.open(1, call({ url: "https://komga.example.com/opds" }));
		expect(head.status).toBe(302);
		expect(head.location).toBe("http://evil.example.com/steal");
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("caps the open requests of one page", async () => {
		const { http } = setup({ c1: s3 });
		for (let i = 0; i < 16; i++) await http.open(1, call());
		await refused(http.open(1, call()));
		await http.open(2, call());
		expect(http.openCount()).toBe(17);
	});
});

describe("errors never carry a URL or a secret", () => {
	it("a network error comes back as a bare code", async () => {
		const { http } = setup({ c1: s3 }, () => {
			throw new Error(`connect ECONNREFUSED ${LIST} ${SECRET}`);
		});
		const err = await http.open(1, call()).catch((e: Error) => e);
		expect(err).toBeInstanceOf(Error);
		expect((err as Error).message).toBe(E_CONNECTOR_NETWORK);
		expect((err as Error).cause).toBeUndefined();
	});

	it("a body that breaks off comes back as a bare code", async () => {
		let n = 0;
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (n++ === 0) controller.enqueue(new Uint8Array(3));
				else controller.error(new Error(`socket hang up ${OBJECT} ${PASSWORD}`));
			},
		});
		const { http } = setup({ c1: s3 }, () => new Response(body, { status: 200 }));
		await http.open(1, call({ stream: "broken", url: OBJECT, kind: "file" }));
		const err = await http.read(1, "broken").catch((e: Error) => e);
		expect((err as Error).message).toBe(E_CONNECTOR_NETWORK);
		expect(http.openCount()).toBe(0);
	});
});

describe("reading the body", () => {
	it("hands on no more than asked, then ends", async () => {
		const { state, response } = answer(200, [
			new Uint8Array(6).fill(1),
			new Uint8Array(6).fill(2),
			new Uint8Array(6).fill(3),
			new Uint8Array(6).fill(4),
		]);
		const { http } = setup({ c1: s3 }, () => response);
		await http.open(1, call({ stream: "r", url: OBJECT, kind: "file", maxBytes: 8 }));
		const first = await http.read(1, "r");
		expect(first).toEqual(new Uint8Array([1, 1, 1, 1, 1, 1, 2, 2]));
		await vi.waitFor(() => expect(state.cancelled).toBe(true));
		expect(await http.read(1, "r")).toBeNull();
		expect(http.openCount()).toBe(0);
	});

	it("reads only as the page asks", async () => {
		const chunk = new Uint8Array(512 * 1024);
		const { state, response } = answer(
			200,
			Array.from({ length: 8 }, () => chunk),
		);
		const { http } = setup({ c1: s3 }, () => response);
		await http.open(1, call({ stream: "p", url: OBJECT, kind: "file", maxBytes: 10_000_000 }));
		const got = await http.read(1, "p");
		expect(got?.byteLength).toBe(1024 * 1024);
		expect(state.pulled).toBeLessThan(5);
	});

	it("refuses to read another page's stream", async () => {
		const { http } = setup({ c1: s3 });
		await http.open(1, call({ stream: "mine" }));
		await refused(http.read(2, "mine"));
	});
});

describe("cancel", () => {
	it("aborts a request still waiting for its answer", async () => {
		let signal: AbortSignal | undefined;
		const fetch = vi.fn(
			(_url: string | URL | Request, init?: RequestInit) =>
				new Promise<Response>((_, reject) => {
					signal = init?.signal ?? undefined;
					signal?.addEventListener("abort", () => reject(new Error("aborted")));
				}),
		);
		const http = createConnectorHttp({
			config: async () => s3,
			fetch: fetch as unknown as typeof globalThis.fetch,
			lookup,
		});
		const pending = http.open(1, call({ stream: "slow" }));
		await vi.waitFor(() => expect(signal).toBeDefined());
		http.cancel(1, "slow");
		expect(signal?.aborted).toBe(true);
		await expect(pending).rejects.toThrow(E_CONNECTOR_NETWORK);
		expect(http.openCount()).toBe(0);
	});

	it("stops a body being read, and everything of a page that goes away", async () => {
		const first = answer(200, [new Uint8Array(4), new Uint8Array(4)]);
		const answers = [first.response, answer(200, [new Uint8Array(4)]).response];
		const { http } = setup({ c1: s3 }, () => answers.shift() as Response);
		await http.open(1, call({ stream: "a", url: OBJECT, kind: "file" }));
		await http.open(1, call({ stream: "b" }));
		http.cancel(1, "a");
		await vi.waitFor(() => expect(first.state.cancelled).toBe(true));
		http.drop(1);
		expect(http.openCount()).toBe(0);
		await refused(http.read(1, "b"));
	});

	it("gives up on a server that does not answer", async () => {
		vi.useFakeTimers();
		try {
			const fetch = vi.fn(
				(_url: string | URL | Request, init?: RequestInit) =>
					new Promise<Response>((_, reject) =>
						init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
					),
			);
			// No signing: an OPDS connection reaches fetch on microtasks alone, which fake timers run.
			const http = createConnectorHttp({
				config: async () => opds,
				fetch: fetch as unknown as typeof globalThis.fetch,
				lookup,
			});
			const pending = http
				.open(1, call({ url: "https://komga.example.com/opds" }))
				.catch((e: Error) => e);
			await vi.advanceTimersByTimeAsync(0);
			expect(fetch).toHaveBeenCalledOnce();
			await vi.advanceTimersByTimeAsync(30_000);
			expect(((await pending) as Error).message).toBe(E_CONNECTOR_NETWORK);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("names that resolve to link-local addresses", () => {
	it.each([
		["169.254.169.254"],
		["fe80::1"],
		["FE80::a:b"],
		["::ffff:169.254.169.254"],
		["fd00:ec2::254"],
	])("refuses a saved host that resolves to %s, before any request", async (address) => {
		resolvesTo["s3.example.com"] = [PUBLIC_ADDRESS, address];
		const { http, fetch } = setup({ c1: s3 });
		await refused(http.open(1, call()));
		expect(fetch).not.toHaveBeenCalled();
		expect(http.openCount()).toBe(0);
	});

	it("refuses a draft whose name resolves to a metadata address", async () => {
		resolvesTo["s3.example.com"] = ["169.254.169.254"];
		const { http, fetch } = setup({});
		await refused(http.open(1, call({ connection: { draft: s3 }, url: DRAFT_LIST })));
		expect(fetch).not.toHaveBeenCalled();
	});

	it("refuses a name that turns link-local between the check and the connection", async () => {
		const atConnect = vi.fn(async () => [{ address: "169.254.169.254", family: 4 }]);
		const http = createConnectorHttp({
			config: async () => plainOpds,
			fetch: createCheckedFetch((address) => !isLinkLocalAddress(address), atConnect),
			lookup,
		});
		await expect(http.open(1, call({ url: "http://nas.local:8080/opds" }))).rejects.toThrow(
			E_CONNECTOR_NETWORK,
		);
		expect(lookup).toHaveBeenCalledWith("nas.local");
		expect(atConnect).toHaveBeenCalledWith("nas.local", expect.any(Number));
		expect(http.openCount()).toBe(0);
	});

	it.each([
		["192.168.1.20"],
		["10.0.0.5"],
		["172.16.4.4"],
		["fd12:3456::1"],
		["127.0.0.1"],
	])("keeps private and local addresses like %s reachable", async (address) => {
		resolvesTo["nas.local"] = [address];
		const { http, fetch } = setup({ c1: plainOpds });
		await http.open(1, call({ url: "http://nas.local:8080/opds" }));
		expect(lookup).toHaveBeenCalledWith("nas.local");
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("looks up names only, not addresses written as such", async () => {
		const lan = { ...plainOpds, catalogUrl: "http://192.168.1.20:8080/opds" };
		const { http, fetch } = setup({ c1: lan });
		await http.open(1, call({ url: "http://192.168.1.20:8080/opds" }));
		expect(lookup).not.toHaveBeenCalled();
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("answers a failed lookup as a network error", async () => {
		const { http, fetch } = setup({ c1: s3 });
		lookup.mockRejectedValueOnce(new Error("ENOTFOUND s3.example.com"));
		await expect(http.open(1, call())).rejects.toThrow(new Error(E_CONNECTOR_NETWORK));
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("the connections' keys", () => {
	const reversed: Cipher = {
		isSecure: () => true,
		encrypt: (text) => Buffer.from([...text].reverse().join(""), "utf8"),
		decrypt: (data) => [...data.toString("utf8")].reverse().join(""),
	};
	let dir = "";
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	function fresh(cipher: Cipher = reversed) {
		dir = mkdtempSync(path.join(os.tmpdir(), "lesefluss-connectors-"));
		return createConnectorStore(
			createSecretStore(path.join(dir, "connectors.json"), cipher, isConnectorKey),
		);
	}

	it("keeps a connection and reads it back", async () => {
		const store = fresh();
		await store.save("abc123", s3);
		expect(await store.get("abc123")).toEqual(s3);
		await store.remove("abc123");
		expect(await store.get("abc123")).toBeNull();
	});

	it("fails closed without a keyring", async () => {
		const store = fresh({ ...reversed, isSecure: () => false });
		await expect(store.save("abc123", s3)).rejects.toThrow(KEYRING_REQUIRED);
		expect(await store.get("abc123")).toBeNull();
	});

	it("refuses a connection that is not one, or a bad id, with a bare code", async () => {
		const store = fresh();
		await expect(store.save("abc123", { ...s3, endpoint: "ftp://x" })).rejects.toThrow(
			new Error(E_CONNECTOR_CONFIG),
		);
		await expect(store.save("abc123", { ...s3, bucket: "a/b@evil" })).rejects.toThrow(
			new Error(E_CONNECTOR_CONFIG),
		);
		await refused(store.save("../x", s3));
	});

	it("is out of reach of the page's secrets channels", () => {
		expect(isSecretKey("connector-config:abc123")).toBe(false);
		expect(isConnectorKey("sync_token")).toBe(false);
	});
});
