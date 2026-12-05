import { describe, expect, it } from "vitest";
import { serialFetchUrl, serialPostAllowed } from "../serial-fetch";

const AJAX = "https://www.scribblehub.com/wp-admin/admin-ajax.php";
const FORM = "application/x-www-form-urlencoded; charset=UTF-8";
const okBody = "action=wi_getreleases_pagination&pagenum=2&mypostid=12345";

describe("serialFetchUrl", () => {
	it.each([
		"https://www.royalroad.com/fictions/best-rated",
		"http://royalroad.com/fiction/1",
		"https://archiveofourown.org/works/1",
		"https://www.scribblehub.com/series-ranking/",
		"https://www.wuxiaworld.com/api/novels/search?query=x",
	])("allows a provider page: %s", (raw) => {
		expect(serialFetchUrl(raw)?.href).toBe(new URL(raw).href);
	});

	it.each([
		["another host", "https://example.com/"],
		["a look-alike host", "https://www.royalroad.com.evil.test/"],
		["a subdomain not listed", "https://api.royalroad.com/"],
		["a non-http scheme", "file:///etc/passwd"],
		["the app's own scheme", "app://localhost/index.html"],
		["ftp", "ftp://www.royalroad.com/"],
		["userinfo", "https://user:pass@www.royalroad.com/"],
		["a user name only", "https://user@www.royalroad.com/"],
		["a port", "https://www.royalroad.com:8443/"],
		["a private address", "http://192.168.1.1/"],
		["loopback", "http://127.0.0.1/"],
		["link-local metadata", "http://169.254.169.254/latest/meta-data"],
		["an IPv6 literal", "http://[::1]/"],
		["no URL", "not a url"],
	])("refuses %s", (_name, raw) => {
		expect(serialFetchUrl(raw)).toBeNull();
	});
});

describe("serialPostAllowed", () => {
	const ajax = new URL(AJAX);

	it("rebuilds the pagination body", () => {
		expect(serialPostAllowed(ajax, `${okBody}&extra=1`, FORM)).toEqual({
			body: okBody,
			contentType: "application/x-www-form-urlencoded",
		});
	});

	it.each([
		["another path", new URL("https://www.scribblehub.com/series/1/"), okBody, FORM],
		["plain http", new URL("http://www.scribblehub.com/wp-admin/admin-ajax.php"), okBody, FORM],
		[
			"another provider",
			new URL("https://www.royalroad.com/wp-admin/admin-ajax.php"),
			okBody,
			FORM,
		],
		["a query string", new URL(`${AJAX}?action=x`), okBody, FORM],
		["a JSON body", ajax, okBody, "application/json"],
		["no content type", ajax, okBody, undefined],
		["another action", ajax, "action=delete_post&pagenum=1&mypostid=1", FORM],
		["page 0", ajax, "action=wi_getreleases_pagination&pagenum=0&mypostid=1", FORM],
		["a page past 1000", ajax, "action=wi_getreleases_pagination&pagenum=1001&mypostid=1", FORM],
		["a non-numeric post id", ajax, "action=wi_getreleases_pagination&pagenum=1&mypostid=x", FORM],
		["no body", ajax, undefined, FORM],
	])("refuses %s", (_name, url, body, contentType) => {
		expect(serialPostAllowed(url, body, contentType)).toBeNull();
	});
});
