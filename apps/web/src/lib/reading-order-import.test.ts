import { describe, expect, it, vi } from "vitest";
import {
	allowedReadingOrderUrl,
	handleReadingOrderImportRequest,
	type ReadingOrderImportDeps,
} from "./reading-order-import";

const PAGE = `<!DOCTYPE html><html><head><title>Hickman | Comic Book Reading Orders</title></head><body>
<h1>Hickman</h1>
<ol class="issues">
<li class="aside note-row"><p>Start at New Avengers Vol. 3 #1 (2013).</p></li>
<li class="issue"><span class="issue-title">Secret Warriors #1<span class="sr"> (one-shot)</span></span><span class="year">(2009)</span></li>
<li class="evrow"><p class="ev-line">Read <a href="/marvel/events/infinity/">Infinity</a> here.</p></li>
</ol></body></html>`;

const GUIDE = "https://comicbookreadingorders.com/guides/jonathan-hickmans-marvel-2009-2015/";

function request(body: unknown): Request {
	return new Request("https://lesefluss.test/api/import/reading-order", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

const html = (body: string, headers: Record<string, string> = {}) =>
	new Response(body, {
		status: 200,
		headers: { "content-type": "text/html; charset=utf-8", ...headers },
	});
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

function deps(fetch: ReadingOrderImportDeps["fetch"], overrides: ReadingOrderImportDeps = {}) {
	return { fetch, checkLimit: () => ({ ok: true }), ...overrides };
}

describe("allowedReadingOrderUrl", () => {
	it.each([
		GUIDE,
		"https://www.comicbookreadingorders.com/marvel/x/",
		"https://COMICBOOKREADINGORDERS.com/x",
		"https://comicbookreadingorders.com:443/x",
	])("allows %s", (url) => {
		expect(allowedReadingOrderUrl(url)).not.toBeNull();
	});

	it.each([
		"http://comicbookreadingorders.com/x",
		"https://comicbookreadingorders.com:8443/x",
		"https://user:pw@comicbookreadingorders.com/x",
		"https://comicbookreadingorders.com.evil.test/x",
		"https://evil.test/?comicbookreadingorders.com",
		"https://127.0.0.1/x",
		"https://localhost/x",
		"file:///etc/passwd",
		"not a url",
	])("refuses %s", (url) => {
		expect(allowedReadingOrderUrl(url)).toBeNull();
	});
});

describe("handleReadingOrderImportRequest", () => {
	it("answers the page's name and lines, never its HTML", async () => {
		const fetch = vi.fn(async () => html(PAGE));
		const res = await handleReadingOrderImportRequest(request({ url: GUIDE }), "u1", deps(fetch));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			name: "Hickman",
			lines: ["Secret Warriors #1 (2009)", "Infinity (Event)"],
			url: GUIDE,
		});
		expect(fetch).toHaveBeenCalledWith(
			new URL(GUIDE),
			expect.objectContaining({ redirect: "manual" }),
		);
	});

	it("never fetches a host off the allowlist", async () => {
		const fetch = vi.fn(async () => html(PAGE));
		for (const url of [
			"https://evil.test/",
			"http://comicbookreadingorders.com/x",
			"https://169.254.169.254/",
		]) {
			const res = await handleReadingOrderImportRequest(request({ url }), "u1", deps(fetch));
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ error: "HOST_NOT_ALLOWED" });
		}
		expect(fetch).not.toHaveBeenCalled();
	});

	it("follows redirects on the allowlist and refuses one that leaves it", async () => {
		const fetch = vi
			.fn<NonNullable<ReadingOrderImportDeps["fetch"]>>()
			.mockResolvedValueOnce(redirect("/guides/moved/"))
			.mockResolvedValueOnce(html(PAGE));
		const ok = await handleReadingOrderImportRequest(request({ url: GUIDE }), "u1", deps(fetch));
		expect(ok.status).toBe(200);
		expect((await ok.json()).url).toBe("https://comicbookreadingorders.com/guides/moved/");

		const off = vi.fn(async () => redirect("http://169.254.169.254/latest/meta-data/"));
		const refused = await handleReadingOrderImportRequest(request({ url: GUIDE }), "u1", deps(off));
		expect(refused.status).toBe(400);
		expect(off).toHaveBeenCalledTimes(1);
	});

	it("stops after three redirects", async () => {
		const fetch = vi.fn(async () => redirect(GUIDE));
		const res = await handleReadingOrderImportRequest(request({ url: GUIDE }), "u1", deps(fetch));
		expect(res.status).toBe(502);
		expect(fetch).toHaveBeenCalledTimes(4);
	});

	it("is rate-limited per user", async () => {
		const checkLimit = vi.fn(() => ({ ok: false, retryAfter: 42 }));
		const fetch = vi.fn(async () => html(PAGE));
		const res = await handleReadingOrderImportRequest(
			request({ url: GUIDE }),
			"u7",
			deps(fetch, { checkLimit }),
		);
		expect(res.status).toBe(429);
		expect(res.headers.get("Retry-After")).toBe("42");
		expect(checkLimit).toHaveBeenCalledWith("reading-order-import:u7", {
			max: 10,
			windowMs: 60_000,
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it("refuses a page past the size cap, declared or streamed", async () => {
		const declared = vi.fn(async () =>
			html("<p></p>", { "content-length": String(3 * 1024 * 1024) }),
		);
		expect(
			(await handleReadingOrderImportRequest(request({ url: GUIDE }), "u1", deps(declared))).status,
		).toBe(413);
		const streamed = vi.fn(async () => html("x".repeat(2 * 1024 * 1024 + 1)));
		expect(
			(await handleReadingOrderImportRequest(request({ url: GUIDE }), "u1", deps(streamed))).status,
		).toBe(413);
	});

	it("gives up on a page that does not answer in time", async () => {
		const fetch = vi.fn(
			(_url: URL | RequestInfo, init?: RequestInit) =>
				new Promise<Response>((_, reject) =>
					init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
				),
		);
		const res = await handleReadingOrderImportRequest(
			request({ url: GUIDE }),
			"u1",
			deps(fetch, { timeoutMs: 20 }),
		);
		expect(res.status).toBe(504);
	});

	it("refuses what is not an HTML reading order", async () => {
		const json = vi.fn(
			async () => new Response("{}", { headers: { "content-type": "application/json" } }),
		);
		expect(
			(await handleReadingOrderImportRequest(request({ url: GUIDE }), "u1", deps(json))).status,
		).toBe(422);
		const empty = vi.fn(async () => html("<html><body><p>Nothing</p></body></html>"));
		const res = await handleReadingOrderImportRequest(request({ url: GUIDE }), "u1", deps(empty));
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({ error: "NO_READING_ORDER" });
		const gone = vi.fn(async () => new Response("no", { status: 404 }));
		expect(
			(await handleReadingOrderImportRequest(request({ url: GUIDE }), "u1", deps(gone))).status,
		).toBe(502);
	});

	it("rejects a malformed payload", async () => {
		const fetch = vi.fn(async () => html(PAGE));
		expect(
			(await handleReadingOrderImportRequest(request({ url: GUIDE, extra: 1 }), "u1", deps(fetch)))
				.status,
		).toBe(400);
		expect((await handleReadingOrderImportRequest(request({}), "u1", deps(fetch))).status).toBe(
			400,
		);
	});
});
