import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCheckedFetch, type ResolveAll } from "./connector-fetch";
import { isLinkLocalAddress } from "./connector-http";

let server: http.Server;
let port = 0;
let hits: { method?: string; url?: string; range?: string }[] = [];

beforeEach(async () => {
	hits = [];
	server = http.createServer((req, res) => {
		hits.push({ method: req.method, url: req.url, range: req.headers.range });
		if (req.url === "/moved") {
			res.writeHead(302, { location: "http://elsewhere.example/" }).end();
			return;
		}
		res.writeHead(206, { "content-type": "application/pdf", "content-range": "bytes 0-4/10" });
		res.end(req.method === "HEAD" ? undefined : "%PDF-");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	port = (server.address() as AddressInfo).port;
});
afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

const answers = (address: string): ResolveAll =>
	vi.fn(async () => [{ address, family: address.includes(":") ? 6 : 4 }]);
const allowed = (address: string) => !isLinkLocalAddress(address);

describe("connector requests connect only to an address that passes the check", () => {
	it("sends the method and headers and answers status, headers and body like fetch", async () => {
		const checked = createCheckedFetch(allowed, answers("127.0.0.1"));
		const res = await checked(`http://storage.test:${port}/books/a.pdf`, {
			headers: { range: "bytes=0-4" },
		});
		expect(res.status).toBe(206);
		expect(res.headers.get("content-range")).toBe("bytes 0-4/10");
		expect(await res.text()).toBe("%PDF-");
		expect(hits).toEqual([{ method: "GET", url: "/books/a.pdf", range: "bytes=0-4" }]);
	});

	it("answers HEAD without a body and hands a redirect back unfollowed", async () => {
		const checked = createCheckedFetch(allowed, answers("127.0.0.1"));
		const head = await checked(`http://storage.test:${port}/a`, { method: "HEAD" });
		expect(head.status).toBe(206);
		expect(head.body).toBeNull();
		const moved = await checked(`http://storage.test:${port}/moved`);
		expect(moved.status).toBe(302);
		expect(moved.headers.get("location")).toBe("http://elsewhere.example/");
		expect(hits.map((hit) => hit.url)).toEqual(["/a", "/moved"]);
	});

	it.each([
		["169.254.169.254"],
		["fe80::1"],
		["fd00:ec2::254"],
	])("refuses to connect when the name answers %s at connect time", async (address) => {
		const resolve = answers(address);
		const checked = createCheckedFetch(allowed, resolve);
		await expect(checked(`http://storage.test:${port}/a`)).rejects.toThrow();
		expect(resolve).toHaveBeenCalledWith("storage.test", expect.any(Number));
		expect(hits).toEqual([]);
	});

	it("refuses a name when any one of its addresses is link-local", async () => {
		const resolve: ResolveAll = async () => [
			{ address: "127.0.0.1", family: 4 },
			{ address: "169.254.169.254", family: 4 },
		];
		await expect(
			createCheckedFetch(allowed, resolve)(`http://storage.test:${port}/a`),
		).rejects.toThrow();
		expect(hits).toEqual([]);
	});

	it("refuses an address written in the URL, where no lookup runs", async () => {
		const checked = createCheckedFetch(allowed, answers("127.0.0.1"));
		await expect(checked("http://169.254.169.254/latest/meta-data/")).rejects.toThrow();
		await expect(checked("http://[fd00:ec2::254]/")).rejects.toThrow();
	});

	it("stops on abort", async () => {
		const abort = new AbortController();
		abort.abort();
		const checked = createCheckedFetch(allowed, answers("127.0.0.1"));
		await expect(
			checked(`http://storage.test:${port}/a`, { signal: abort.signal }),
		).rejects.toThrow();
	});
});

describe("a write's body", () => {
	it("goes out with its length, and a body kind the connectors never send is refused", async () => {
		const got: { method?: string; length?: string; body: string }[] = [];
		const writes = http.createServer((req, res) => {
			let body = "";
			req.on("data", (chunk) => {
				body += chunk;
			});
			req.on("end", () => {
				got.push({ method: req.method, length: req.headers["content-length"], body });
				res.writeHead(200, { etag: '"e1"' }).end();
			});
		});
		await new Promise<void>((resolve) => writes.listen(0, "127.0.0.1", resolve));
		const writesPort = (writes.address() as AddressInfo).port;
		try {
			const checked = createCheckedFetch(allowed, answers("127.0.0.1"));
			const res = await checked(`http://storage.test:${writesPort}/a.pdf`, {
				method: "PUT",
				body: new TextEncoder().encode("%PDF-1.7"),
			});
			expect(res.headers.get("etag")).toBe('"e1"');
			await checked(`http://storage.test:${writesPort}/a.pdf?uploadId=u`, {
				method: "POST",
				body: "<x/>",
			});
			expect(got).toEqual([
				{ method: "PUT", length: "8", body: "%PDF-1.7" },
				{ method: "POST", length: "4", body: "<x/>" },
			]);
			await expect(
				checked(`http://storage.test:${writesPort}/a.pdf`, {
					method: "PUT",
					body: new Blob(["x"]),
				}),
			).rejects.toThrow("unsupported body");
			expect(got).toHaveLength(2);
		} finally {
			await new Promise<void>((resolve) => writes.close(() => resolve()));
		}
	});
});
