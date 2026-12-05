import { lookup } from "node:dns/promises";
import { app, ipcMain, net } from "electron";
import { CHANNELS } from "../shared/ipc-contract";
import { senderWindow } from "./ipc";
import { chromeUserAgent, createSerialFetch, type SerialRequest } from "./serial-fetch";

const headerOf = (headers: Record<string, string | string[]>, name: string): string | null => {
	const value = headers[name];
	return (Array.isArray(value) ? value[0] : value) ?? null;
};

/**
 * Chromium's network stack, so a site sees Chrome's TLS, as Android's
 * OkHttp+Conscrypt path does. No cookies are sent or kept. A redirect is
 * handed back instead of followed: Chromium needs `followRedirect` in the same
 * tick, too soon for the next hop's address check.
 */
const chromiumRequest: SerialRequest = ({ url, method, headers, body, signal }) =>
	new Promise((resolve, reject) => {
		const req = net.request({
			url,
			method,
			redirect: "manual",
			credentials: "omit",
			useSessionCookies: false,
			cache: "no-store",
			bypassCustomProtocolHandlers: true,
		});
		for (const [name, value] of Object.entries(headers)) req.setHeader(name, value);
		let settled = false;
		const settle = () => {
			const first = !settled;
			settled = true;
			return first;
		};
		const abort = () => {
			req.abort();
			if (settle()) reject(new Error("aborted"));
		};
		if (signal.aborted) return abort();
		signal.addEventListener("abort", abort, { once: true });
		req.on("redirect", (status, redirectMethod, location) => {
			if (settle()) resolve({ kind: "redirect", status, method: redirectMethod, location });
			req.abort();
		});
		req.on("response", (res) => {
			if (!settle()) return;
			resolve({
				kind: "response",
				status: res.statusCode,
				contentType: headerOf(res.headers, "content-type"),
				contentLength: headerOf(res.headers, "content-length"),
				body: res as unknown as AsyncIterable<Uint8Array>,
			});
		});
		req.on("error", (err) => {
			if (settle()) reject(err);
		});
		if (body !== undefined) req.write(body);
		req.end();
	});

export function registerSerialFetchHandler(): void {
	const serialFetch = createSerialFetch({
		request: chromiumRequest,
		lookup: async (hostname) =>
			(await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address),
		userAgent: chromeUserAgent(app.userAgentFallback),
	});
	ipcMain.handle(CHANNELS.serialFetch, (event, payload: unknown) => {
		senderWindow(event);
		return serialFetch(payload);
	});
}
