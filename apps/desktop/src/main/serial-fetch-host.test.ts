import type { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeRequest = EventEmitter & {
	options: Record<string, unknown>;
	headers: Record<string, string>;
	abort: ReturnType<typeof vi.fn>;
	setHeader(name: string, value: string): void;
	write: ReturnType<typeof vi.fn>;
	end: ReturnType<typeof vi.fn>;
};

const state = vi.hoisted(() => ({
	handlers: new Map<string, (event: unknown, payload?: unknown) => unknown>(),
	senderWindow: vi.fn(),
	requests: [] as FakeRequest[],
	onEnd: (_req: FakeRequest) => {},
}));

vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	return {
		app: { userAgentFallback: "Mozilla/5.0 Chrome/148.0 Electron/42.0 Safari/537.36" },
		ipcMain: {
			handle: (channel: string, handler: (event: unknown, payload?: unknown) => unknown) =>
				state.handlers.set(channel, handler),
		},
		net: {
			request: (options: Record<string, unknown>) => {
				const req: FakeRequest = Object.assign(new EventEmitter(), {
					options,
					headers: {} as Record<string, string>,
					abort: vi.fn(),
					setHeader(name: string, value: string) {
						req.headers[name] = value;
					},
					write: vi.fn(),
					end: vi.fn(() => state.onEnd(req)),
				});
				state.requests.push(req);
				return req;
			},
		},
	};
});
vi.mock("node:dns/promises", () => ({
	lookup: async () => [{ address: "104.18.0.1", family: 4 }],
}));
vi.mock("./ipc", () => ({ senderWindow: state.senderWindow }));

const { registerSerialFetchHandler } = await import("./serial-fetch-host");
const { CHANNELS } = await import("../shared/ipc-contract");

function response(status: number, html: string) {
	return Object.assign(
		(async function* () {
			yield new TextEncoder().encode(html);
		})(),
		{ statusCode: status, headers: { "content-type": ["text/html"] } },
	);
}

const call = (payload: unknown) => {
	const handler = state.handlers.get(CHANNELS.serialFetch);
	if (!handler) throw new Error("no handler");
	return handler({ sender: {} }, payload);
};

beforeEach(() => {
	state.handlers.clear();
	state.requests = [];
	state.senderWindow.mockReset();
	registerSerialFetchHandler();
});

describe("serial:fetch over Chromium", () => {
	it("checks the sender, then asks without cookies, redirects or the app's protocol handlers", async () => {
		state.onEnd = (req) => req.emit("response", response(200, "<p>ok</p>"));
		await expect(call({ url: "https://www.royalroad.com/", method: "GET" })).resolves.toEqual({
			status: 200,
			html: "<p>ok</p>",
		});
		expect(state.senderWindow).toHaveBeenCalledOnce();
		expect(state.requests[0]?.options).toMatchObject({
			redirect: "manual",
			credentials: "omit",
			useSessionCookies: false,
			bypassCustomProtocolHandlers: true,
		});
		expect(state.requests[0]?.headers["User-Agent"]).toBe("Mozilla/5.0 Chrome/148.0 Safari/537.36");
	});

	it("refuses a call whose sender is not the app's window", async () => {
		state.senderWindow.mockImplementation(() => {
			throw new Error("E_FORBIDDEN_SENDER");
		});
		expect(() => call({ url: "https://www.royalroad.com/", method: "GET" })).toThrow();
		expect(state.requests).toHaveLength(0);
	});

	it("hands a redirect back and aborts it, so the next hop is checked before it is asked", async () => {
		state.onEnd = (req) => {
			if (state.requests.length === 1) req.emit("redirect", 301, "GET", "https://evil.test/");
		};
		await expect(call({ url: "https://www.royalroad.com/", method: "GET" })).rejects.toThrow(
			"E_SERIAL_REFUSED",
		);
		expect(state.requests).toHaveLength(1);
		expect(state.requests[0]?.abort).toHaveBeenCalled();
	});
});
