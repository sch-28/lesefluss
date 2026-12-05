import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ desktop: true, serialFetch: vi.fn() }));

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
}));
vi.mock("../native-http", () => ({ NativeHttp: {} }));
vi.mock("../../../utils/platform", () => ({
	get IS_DESKTOP() {
		return state.desktop;
	},
}));
vi.mock("../../desktop", () => ({
	getDesktopBridge: () => (state.desktop ? { serial: { fetch: state.serialFetch } } : null),
}));

import { fetchHtml } from "../fetch";
import { platformThrottleMs } from "../utils/throttle";

const mockFetch = vi.fn();
const URL_RR = "https://www.royalroad.com/fictions/best-rated";

async function failureOf(): Promise<string> {
	const err = await fetchHtml(URL_RR).catch((e: unknown) => e);
	expect(err).toBeInstanceOf(Error);
	return (err as Error).message;
}

beforeEach(() => {
	state.desktop = true;
	state.serialFetch.mockReset();
	mockFetch.mockReset();
	vi.stubGlobal("fetch", mockFetch);
});

describe("fetchHtml in the desktop app", () => {
	it("fetches through the main process, never the catalog proxy", async () => {
		state.serialFetch.mockResolvedValue({ status: 200, html: "<p>ok</p>" });
		await expect(fetchHtml(URL_RR)).resolves.toBe("<p>ok</p>");
		expect(state.serialFetch).toHaveBeenCalledWith({ url: URL_RR, method: "GET" });
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("passes a POST's body and content type", async () => {
		state.serialFetch.mockResolvedValue({ status: 200, html: "<li></li>" });
		const url = "https://www.scribblehub.com/wp-admin/admin-ajax.php";
		await fetchHtml(url, {
			method: "POST",
			body: "a=1",
			contentType: "application/x-www-form-urlencoded",
		});
		expect(state.serialFetch).toHaveBeenCalledWith({
			url,
			method: "POST",
			body: "a=1",
			contentType: "application/x-www-form-urlencoded",
		});
	});

	it.each([
		["a 403", { status: 403, html: "Forbidden" }],
		["a challenge page", { status: 200, html: "<title>Just a moment...</title>" }],
		["a challenge page with 503", { status: 503, html: '<form id="challenge-form">' }],
	])("reports %s as a Cloudflare block", async (_name, answer) => {
		state.serialFetch.mockResolvedValue(answer);
		expect(await failureOf()).toBe("CLOUDFLARE_CHALLENGE");
	});

	it("names another error status", async () => {
		state.serialFetch.mockResolvedValue({ status: 404, html: "nope" });
		expect(await failureOf()).toBe("FETCH_FAILED:404");
	});

	it.each([
		["E_SERIAL_TOO_LARGE", "TOO_LARGE"],
		["E_SERIAL_REFUSED", "This link isn't valid or can't be loaded."],
		["E_SERIAL_UNSUPPORTED", "This page isn't a web page that can be read here."],
		["E_SERIAL_BUSY", "Too many requests. Try again in a minute."],
		["E_SERIAL_NETWORK", "FETCH_FAILED"],
	])("maps %s from main", async (code, message) => {
		state.serialFetch.mockRejectedValue(
			new Error(`Error invoking remote method 'serial:fetch': Error: ${code}`),
		);
		expect(await failureOf()).toBe(message);
	});

	it("never says a block needs the mobile app's web fallback", async () => {
		state.serialFetch.mockResolvedValue({ status: 403, html: "" });
		mockFetch.mockResolvedValue(
			new Response(JSON.stringify({ error: "upstream failed (403)" }), { status: 502 }),
		);
		expect(await failureOf()).not.toContain("web app");
	});

	it("paces requests like a phone", () => {
		expect(platformThrottleMs(1000, 5000)).toBe(1000);
	});
});

describe("fetchHtml in a browser", () => {
	it("keeps using the catalog proxy", async () => {
		state.desktop = false;
		mockFetch.mockResolvedValue(
			new Response(JSON.stringify({ html: "<p>proxied</p>" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
		await expect(fetchHtml(URL_RR)).resolves.toBe("<p>proxied</p>");
		expect(mockFetch.mock.calls[0]?.[0]).toMatch(/\/proxy\/article$/);
		expect(state.serialFetch).not.toHaveBeenCalled();
		expect(platformThrottleMs(1000, 5000)).toBe(5000);
	});
});
