import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	chromeUserAgent,
	createSerialFetch,
	E_SERIAL_BUSY,
	E_SERIAL_NETWORK,
	E_SERIAL_REFUSED,
	E_SERIAL_TOO_LARGE,
	E_SERIAL_UNSUPPORTED,
	isPrivateAddress,
	parseSerialFetch,
	type SerialAnswer,
	type SerialRequest,
} from "./serial-fetch";

const RR = "https://www.royalroad.com/fictions/best-rated";
const AJAX = "https://www.scribblehub.com/wp-admin/admin-ajax.php";
const FORM = "application/x-www-form-urlencoded; charset=UTF-8";
const PAGINATION = "action=wi_getreleases_pagination&pagenum=2&mypostid=12345";
const PUBLIC = ["104.18.0.1"];

async function* chunks(...parts: string[]) {
	for (const part of parts) yield new TextEncoder().encode(part);
}

const page = (
	html: string,
	status = 200,
	contentType = "text/html; charset=utf-8",
): Extract<SerialAnswer, { kind: "response" }> => ({
	kind: "response",
	status,
	contentType,
	contentLength: null,
	body: chunks(html),
});

const redirect = (location: string, status = 301, method = "GET"): SerialAnswer => ({
	kind: "redirect",
	status,
	method,
	location,
});

let request: ReturnType<typeof vi.fn<SerialRequest>>;
let lookup: ReturnType<typeof vi.fn<(host: string) => Promise<string[]>>>;
let serialFetch: ReturnType<typeof createSerialFetch>;

beforeEach(() => {
	request = vi.fn<SerialRequest>();
	lookup = vi.fn(async () => PUBLIC);
	serialFetch = createSerialFetch({ request, lookup, userAgent: "UA" });
});

afterEach(() => {
	vi.useRealTimers();
});

describe("serialFetch", () => {
	it("fetches a provider page with the browser's user agent and no cookies of its own", async () => {
		request.mockResolvedValue(page("<p>ok</p>"));
		await expect(serialFetch({ url: RR, method: "GET" })).resolves.toEqual({
			status: 200,
			html: "<p>ok</p>",
		});
		const init = request.mock.calls[0]?.[0];
		expect(init?.url).toBe(RR);
		expect(init?.method).toBe("GET");
		expect(init?.headers["User-Agent"]).toBe("UA");
		expect(init?.headers.Cookie).toBeUndefined();
	});

	it("hands back an error answer with its status, so the app can tell a Cloudflare block", async () => {
		request.mockResolvedValue(page("<title>Just a moment...</title>", 403));
		await expect(serialFetch({ url: RR, method: "GET" })).resolves.toEqual({
			status: 403,
			html: "<title>Just a moment...</title>",
		});
	});

	it.each([
		["another host", { url: "https://example.com/", method: "GET" }],
		["the app's origin", { url: "app://localhost/index.html", method: "GET" }],
		["a file", { url: "file:///etc/passwd", method: "GET" }],
		["loopback", { url: "http://127.0.0.1:3000/", method: "GET" }],
		["cloud metadata", { url: "http://169.254.169.254/latest/meta-data", method: "GET" }],
		["userinfo", { url: "https://u:p@www.royalroad.com/", method: "GET" }],
		["a port", { url: "https://www.royalroad.com:444/", method: "GET" }],
		["another method", { url: RR, method: "PUT" }],
		["a GET with a body", { url: RR, method: "GET", body: "x" }],
		["no object", "https://www.royalroad.com/"],
		["a POST elsewhere", { url: RR, method: "POST", body: PAGINATION, contentType: FORM }],
		[
			"another POST action",
			{ url: AJAX, method: "POST", body: "action=delete&pagenum=1&mypostid=1", contentType: FORM },
		],
		[
			"a POST without a form type",
			{ url: AJAX, method: "POST", body: PAGINATION, contentType: "application/json" },
		],
		["a long URL", { url: `${RR}?q=${"a".repeat(5000)}`, method: "GET" }],
	])("refuses %s before any request", async (_name, call) => {
		await expect(serialFetch(call)).rejects.toThrow(E_SERIAL_REFUSED);
		expect(request).not.toHaveBeenCalled();
	});

	it("sends the one POST rebuilt from its fields", async () => {
		request.mockResolvedValue(page("<li>ch</li>"));
		await serialFetch({
			url: AJAX,
			method: "POST",
			body: `${PAGINATION}&evil=1`,
			contentType: FORM,
		});
		const init = request.mock.calls[0]?.[0];
		expect(init?.method).toBe("POST");
		expect(init?.body).toBe(PAGINATION);
		expect(init?.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
	});

	it.each([
		["loopback", ["127.0.0.1"]],
		["a LAN address", ["192.168.1.10"]],
		["link-local", ["169.254.169.254"]],
		["IPv6 loopback", ["::1"]],
		["IPv6 unique-local", ["fd00::1"]],
		["IPv4-mapped loopback", ["::ffff:127.0.0.1"]],
		["one private among public", ["104.18.0.1", "10.0.0.1"]],
	])("refuses a provider name that resolves to %s", async (_name, addresses) => {
		lookup.mockResolvedValue(addresses);
		await expect(serialFetch({ url: RR, method: "GET" })).rejects.toThrow(E_SERIAL_REFUSED);
		expect(request).not.toHaveBeenCalled();
	});

	it("follows a redirect within the providers, checking the next host", async () => {
		request
			.mockResolvedValueOnce(redirect("https://www.royalroad.com/fiction/1"))
			.mockResolvedValueOnce(page("<p>fiction</p>"));
		await expect(
			serialFetch({ url: "http://royalroad.com/fiction/1", method: "GET" }),
		).resolves.toEqual({
			status: 200,
			html: "<p>fiction</p>",
		});
		expect(lookup.mock.calls.map(([host]) => host)).toEqual(["royalroad.com", "www.royalroad.com"]);
		expect(request.mock.calls[1]?.[0].url).toBe("https://www.royalroad.com/fiction/1");
	});

	it.each([
		["another host", "https://evil.test/"],
		["loopback", "http://127.0.0.1/"],
		["metadata", "http://169.254.169.254/"],
		["a port", "https://www.royalroad.com:8080/"],
		["another scheme", "file:///etc/passwd"],
	])("refuses a redirect to %s", async (_name, location) => {
		request.mockResolvedValue(redirect(location));
		await expect(serialFetch({ url: RR, method: "GET" })).rejects.toThrow(E_SERIAL_REFUSED);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("refuses a redirect to a provider name that now resolves privately", async () => {
		request.mockResolvedValue(redirect("https://royalroad.com/"));
		lookup.mockResolvedValueOnce(PUBLIC).mockResolvedValueOnce(["10.1.2.3"]);
		await expect(serialFetch({ url: RR, method: "GET" })).rejects.toThrow(E_SERIAL_REFUSED);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("drops a POST's body on a redirect that turns it into a GET", async () => {
		request
			.mockResolvedValueOnce(redirect("https://www.scribblehub.com/", 302, "GET"))
			.mockResolvedValueOnce(page("x"));
		await serialFetch({ url: AJAX, method: "POST", body: PAGINATION, contentType: FORM });
		const second = request.mock.calls[1]?.[0];
		expect(second?.method).toBe("GET");
		expect(second?.body).toBeUndefined();
		expect(second?.headers["Content-Type"]).toBeUndefined();
	});

	it("refuses a redirect that would repeat the POST elsewhere", async () => {
		request.mockResolvedValue(redirect("https://www.scribblehub.com/other.php", 307, "POST"));
		await expect(
			serialFetch({ url: AJAX, method: "POST", body: PAGINATION, contentType: FORM }),
		).rejects.toThrow(E_SERIAL_REFUSED);
	});

	it("gives up after five redirects", async () => {
		request.mockResolvedValue(redirect(RR));
		await expect(serialFetch({ url: RR, method: "GET" })).rejects.toThrow(E_SERIAL_NETWORK);
		expect(request).toHaveBeenCalledTimes(6);
	});

	it("refuses a page that is not HTML or JSON", async () => {
		request.mockResolvedValue(page("%PDF", 200, "application/pdf"));
		await expect(serialFetch({ url: RR, method: "GET" })).rejects.toThrow(E_SERIAL_UNSUPPORTED);
	});

	it("refuses a page over 5 MB, by its header or as it streams", async () => {
		request.mockResolvedValueOnce({ ...page(""), contentLength: String(6 * 1024 * 1024) });
		await expect(serialFetch({ url: RR, method: "GET" })).rejects.toThrow(E_SERIAL_TOO_LARGE);
		const mb = "a".repeat(1024 * 1024);
		request.mockResolvedValueOnce({ ...page(""), body: chunks(mb, mb, mb, mb, mb, "a") });
		await expect(serialFetch({ url: RR, method: "GET" })).rejects.toThrow(E_SERIAL_TOO_LARGE);
	});

	it("cuts a large error page instead of failing", async () => {
		request.mockResolvedValue({ ...page("", 503), body: chunks("a".repeat(300 * 1024)) });
		const res = await serialFetch({ url: RR, method: "GET" });
		expect(res.status).toBe(503);
		expect(res.html.length).toBe(256 * 1024);
	});

	it("decodes the page's charset", async () => {
		request.mockResolvedValue({
			...page("", 200, "text/html; charset=windows-1252"),
			body: (async function* () {
				yield new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
			})(),
		});
		await expect(serialFetch({ url: RR, method: "GET" })).resolves.toMatchObject({ html: "café" });
	});

	it("maps a network failure to a bare code", async () => {
		request.mockRejectedValue(new Error("net::ERR_CONNECTION_RESET at https://www.royalroad.com"));
		await expect(serialFetch({ url: RR, method: "GET" })).rejects.toThrow(/^E_SERIAL_NETWORK$/);
	});

	it("times out a request that never answers, and aborts it", async () => {
		vi.useFakeTimers();
		let signal: AbortSignal | undefined;
		request.mockImplementation((init) => {
			signal = init.signal;
			return new Promise(() => {});
		});
		const pending = serialFetch({ url: RR, method: "GET" });
		const settled = expect(pending).rejects.toThrow(E_SERIAL_NETWORK);
		await vi.advanceTimersByTimeAsync(20_000);
		await settled;
		expect(signal?.aborted).toBe(true);
	});

	it("refuses more than 16 requests at once", async () => {
		request.mockImplementation(() => new Promise(() => {}));
		for (let i = 0; i < 16; i++) void serialFetch({ url: RR, method: "GET" }).catch(() => {});
		await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(16));
		await expect(serialFetch({ url: RR, method: "GET" })).rejects.toThrow(E_SERIAL_BUSY);
	});
});

describe("parseSerialFetch", () => {
	it("refuses an oversized POST body", () => {
		expect(
			parseSerialFetch({ url: AJAX, method: "POST", body: "a".repeat(2000), contentType: FORM }),
		).toBeNull();
	});
});

describe("isPrivateAddress", () => {
	it.each([
		"127.0.0.1",
		"10.0.0.1",
		"172.16.0.1",
		"192.168.0.1",
		"169.254.169.254",
		"100.64.0.1",
		"0.0.0.0",
		"::1",
		"fe80::1",
		"fd00:ec2::254",
		"::ffff:10.0.0.1",
		"not an ip",
	])("blocks %s", (address) => {
		expect(isPrivateAddress(address)).toBe(true);
	});

	it.each(["104.18.0.1", "2606:4700::6810:1"])("allows %s", (address) => {
		expect(isPrivateAddress(address)).toBe(false);
	});
});

describe("chromeUserAgent", () => {
	it("keeps Chrome's tokens and drops Electron's and the app's", () => {
		expect(
			chromeUserAgent(
				"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) lesefluss/3.0.0 Chrome/148.0.7778.280 Electron/42.11.18 Safari/537.36",
			),
		).toBe(
			"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.7778.280 Safari/537.36",
		);
	});
});
