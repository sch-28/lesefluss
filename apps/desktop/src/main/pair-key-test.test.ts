import { describe, expect, it, vi } from "vitest";
import type { ConnectorConfig } from "../../../../packages/core/src/connectors";
import { createConnectorHttp } from "./connector-http";
import { createPairKeyTest } from "./pair-key-test";

const typed: ConnectorConfig = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "eu-1",
	bucket: "comics",
	prefix: "marvel",
	pathStyle: true,
	accessKeyId: "AKIAREADONLYMIA",
	secretAccessKey: "read-only-secret-for-mia",
	plainHttpConfirmed: false,
};
const catalog: ConnectorConfig = {
	kind: "opds",
	catalogUrl: "https://kavita.example.com/opds",
	username: "mia",
	password: "her-password",
	plainHttpConfirmed: false,
};

function keyTest(status: number, body: string) {
	const fetch = vi.fn(
		async (_url: string | URL | Request, _init?: RequestInit) => new Response(body, { status }),
	);
	const http = createConnectorHttp({
		// A different key is never stored: the test must not reach a saved connection.
		config: async () => null,
		fetch: fetch as unknown as typeof globalThis.fetch,
		lookup: async () => ["203.0.113.10"],
		now: () => new Date("2026-12-06T12:00:00Z"),
	});
	return { test: createPairKeyTest(http), fetch, http };
}

describe("testing a different key in main (LESE-368)", () => {
	it("lists the stored folder once, signed with the typed key", async () => {
		const { test, fetch, http } = keyTest(
			200,
			"<ListBucketResult><KeyCount>1</KeyCount></ListBucketResult>",
		);
		expect(await test(typed)).toEqual({ ok: true, detail: "Can read comics/marvel/" });
		expect(fetch).toHaveBeenCalledOnce();
		const [url, init] = fetch.mock.calls[0] ?? [];
		expect(url).toBe("https://s3.example.com/comics?list-type=2&max-keys=1&prefix=marvel%2F");
		expect(String((init?.headers as Record<string, string>).authorization)).toContain(
			"Credential=AKIAREADONLYMIA/",
		);
		expect(http.openCount()).toBe(0);
	});

	it.each([
		[403, "<Error><Code>AccessDenied</Code></Error>", "The key may not list comics/marvel/"],
		[
			403,
			"<Error><Code>RequestTimeTooSkewed</Code></Error>",
			"This device's clock is off; set it right and test again",
		],
		[403, "<Error><Code>InvalidAccessKeyId</Code></Error>", "The access key ID is not known here"],
		[
			403,
			"<Error><Code>SignatureDoesNotMatch</Code></Error>",
			"The secret access key does not match",
		],
		[500, "", "Unexpected answer (500)"],
	])("tells a refused key apart (%i %s)", async (status, body, detail) => {
		expect(await keyTest(status, body).test(typed)).toEqual({ ok: false, detail });
	});

	it("tests an OPDS login on the catalog address", async () => {
		const ok = keyTest(200, "<feed></feed>");
		expect(await ok.test(catalog)).toEqual({ ok: true, detail: "Can read the catalog" });
		expect(ok.fetch.mock.calls[0]?.[0]).toBe("https://kavita.example.com/opds");
		expect(await keyTest(401, "").test(catalog)).toEqual({
			ok: false,
			detail: "The name or password is wrong",
		});
	});

	it("answers a failed request with the host only", async () => {
		const http = createConnectorHttp({
			config: async () => null,
			fetch: (async () => {
				throw new Error("ECONNREFUSED s3.example.com AKIAREADONLYMIA");
			}) as unknown as typeof globalThis.fetch,
			lookup: async () => ["203.0.113.10"],
		});
		expect(await createPairKeyTest(http)(typed)).toEqual({
			ok: false,
			detail: "No answer from s3.example.com",
		});
		expect(http.openCount()).toBe(0);
	});
});
