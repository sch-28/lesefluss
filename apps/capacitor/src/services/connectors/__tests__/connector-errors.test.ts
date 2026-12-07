import { afterEach, describe, expect, it, vi } from "vitest";
import { ERROR_TOASTS } from "../../../pages/library/import-errors";
import { connectorDownload } from "../connector-http";
import { opdsSource } from "../opds-source";
import { s3Source } from "../s3-source";
import type { StorageFile, StorageSource } from "../storage-source";

const KEY = "a1b2c3d4-e5f6-4711-8899-aabbccddeeff";
const SECRET = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";

const kavita = () =>
	opdsSource("c1", {
		kind: "opds",
		catalogUrl: `https://kavita.example/api/opds/${KEY}`,
		username: "jan",
		password: "hunter2-long",
		plainHttpConfirmed: false,
	});
const bucket = () =>
	s3Source("c2", {
		kind: "s3",
		endpoint: "https://s3.example.com",
		region: "auto",
		bucket: "b",
		prefix: "",
		pathStyle: true,
		accessKeyId: "AKIDEXAMPLE",
		secretAccessKey: SECRET,
		plainHttpConfirmed: false,
	});

const answers: Record<string, () => Promise<Response>> = {
	network: async () =>
		Promise.reject(new TypeError(`Failed to fetch https://kavita.example/api/opds/${KEY}`)),
	401: async () => new Response(`<Error><Message>${SECRET}</Message></Error>`, { status: 401 }),
	403: async () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }),
	404: async () => new Response("", { status: 404 }),
	500: async () => new Response("", { status: 500 }),
	garbage: async () => new Response(`<!DOCTYPE x><x>${KEY}</x>`, { status: 200 }),
	huge: async () => new Response("x", { status: 200, headers: { "content-length": "999999999" } }),
};

afterEach(() => vi.unstubAllGlobals());

async function errorsOf(source: StorageSource, file: StorageFile): Promise<Error[]> {
	const out: Error[] = [];
	const catchIt = (p: Promise<unknown>) =>
		p.then(
			() => null,
			(e: Error) => out.push(e),
		);
	await catchIt(source.list(source.root));
	await catchIt(source.download(file, { maxBytes: 1000 }));
	return out;
}

describe("connector errors", () => {
	it("are only codes the import names in words: never an address, a key or the server's text", async () => {
		const seen = new Set<string>();
		for (const [name, answer] of Object.entries(answers)) {
			vi.stubGlobal("fetch", vi.fn(answer));
			const sources: [StorageSource, StorageFile][] = [
				[
					kavita(),
					{
						kind: "file",
						key: "k",
						name: "a.epub",
						size: null,
						sourcePath: "",
						href: `https://kavita.example/api/opds/${KEY}/f`,
					},
				],
				[
					bucket(),
					{
						kind: "file",
						key: "k",
						name: "a.epub",
						size: null,
						sourcePath: "a.epub",
						href: "a.epub",
					},
				],
			];
			for (const [source, file] of sources) {
				for (const err of await errorsOf(source, file)) {
					expect(err.message, name).toMatch(/^[A-Z_]+$/);
					expect(ERROR_TOASTS[err.message], `${name}: ${err.message}`).toBeDefined();
					expect(String(err.stack ?? "")).not.toContain(KEY);
					expect(String(err.stack ?? "")).not.toContain(SECRET);
					seen.add(err.message);
				}
			}
		}
		expect([...seen].sort()).toEqual(
			[
				"FILE_TOO_LARGE",
				"SOURCE_BAD_ANSWER",
				"SOURCE_LOGIN_REJECTED",
				"SOURCE_NOT_FOUND",
				"SOURCE_NO_PERMISSION",
				"SOURCE_UNREACHABLE",
			].sort(),
		);
	});

	it("a refused address is a code too", async () => {
		await expect(kavita().list("https://elsewhere.example/feed")).rejects.toThrow(
			/^SOURCE_REFUSED$/,
		);
	});
});

describe("web downloads", () => {
	it("stop reading once the body passes the cap, without a Content-Length", async () => {
		const body = new ReadableStream<Uint8Array>({
			start(c) {
				for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(400));
				c.close();
			},
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response(body, { status: 200 })),
		);
		await expect(
			connectorDownload({
				url: "https://a.example/f",
				headers: {},
				connection: { id: "c1" },
				plainHttpHost: null,
				maxBytes: 1000,
			}),
		).rejects.toThrow("FILE_TOO_LARGE");
	});

	it("follow no redirect and send no cookies", async () => {
		const fetch = vi.fn(async () => new Response("ok", { status: 200 }));
		vi.stubGlobal("fetch", fetch);
		const answer = await connectorDownload({
			url: "https://a.example/f",
			headers: {},
			connection: { id: "c1" },
			plainHttpHost: null,
			maxBytes: 1000,
		});
		expect(answer.ok && answer.file.size).toBe(2);
		expect(fetch.mock.calls[0]).toEqual([
			"https://a.example/f",
			expect.objectContaining({ method: "GET", redirect: "error", credentials: "omit" }),
		]);
	});

	it("refuse a private scheme or unconfirmed http before sending", async () => {
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		for (const url of ["http://a.example/f", "file:///etc/passwd", "komga://x"]) {
			await expect(
				connectorDownload({
					url,
					headers: {},
					connection: { id: "c1" },
					plainHttpHost: null,
					maxBytes: 10,
				}),
			).rejects.toMatchObject({
				kind: "refused",
			});
		}
		expect(fetch).not.toHaveBeenCalled();
	});
});
