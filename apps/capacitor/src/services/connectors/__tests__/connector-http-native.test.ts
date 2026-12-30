import { beforeEach, describe, expect, it, vi } from "vitest";

const plugin = vi.hoisted(() => ({
	confirmPlainHttp: vi.fn(async (_: { address: string }) => ({ plainHttpGrant: "native-id-1" })),
	request: vi.fn(async (_: Record<string, unknown>) => ({
		status: 200,
		body: "",
		truncated: false,
		headers: { contentType: null, contentLength: null, location: null },
	})),
	download: vi.fn(
		async (_: Record<string, unknown>): Promise<Record<string, unknown>> => ({
			status: 200,
			contentType: "application/epub+zip",
			path: "/cache/connector-downloads/x",
			size: 5,
		}),
	),
	readBytes: vi.fn(
		async (_: Record<string, unknown>): Promise<Record<string, unknown>> => ({
			status: 206,
			contentRange: "bytes 10-14/100",
			data: btoa("hello"),
		}),
	),
	hashFile: vi.fn(
		async (_: Record<string, unknown>): Promise<Record<string, unknown>> => ({
			status: 206,
			contentRange: "bytes 0-99/100",
			sha256: "ab".repeat(32),
			bytesRead: 100,
			overflow: false,
		}),
	),
	cancelDownload: vi.fn(async (_: { id: string }) => {}),
	cancelHash: vi.fn(async (_: { id: string }) => {}),
	discard: vi.fn(async (_: { path: string }) => {}),
	addListener: vi.fn(
		async (_event: string, _listener: (data: { id: string; bytes: number }) => void) => ({
			remove: async () => {},
		}),
	),
}));

vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => "android" },
	registerPlugin: () => plugin,
}));

import {
	connectorDownload,
	connectorHashFile,
	connectorReadBytes,
	connectorRequest,
	hashesNatively,
} from "../connector-http";

beforeEach(() => {
	plugin.confirmPlainHttp.mockClear();
	plugin.request.mockClear();
	plugin.download.mockClear();
	plugin.cancelDownload.mockClear();
	plugin.hashFile.mockClear();
	plugin.cancelHash.mockClear();
	plugin.addListener.mockClear();
	plugin.discard.mockClear();
});

describe("connector requests on Android", () => {
	it("name a confirmed plain-http host by the id native code handed out, never by the host", async () => {
		await connectorRequest({
			url: "http://nas.local:8080/opds",
			method: "GET",
			headers: {},
			connection: { id: "c1" },
			plainHttpHost: "NAS.local",
		});
		expect(plugin.confirmPlainHttp).toHaveBeenCalledWith({ address: "http://nas.local/" });
		const sent = plugin.request.mock.calls[0][0];
		expect(sent).toEqual({
			url: "http://nas.local:8080/opds",
			method: "GET",
			headers: {},
			plainHttpGrant: "native-id-1",
		});
		expect(sent).not.toHaveProperty("plainHttpHost");

		await connectorRequest({
			url: "http://nas.local:8080/opds/next",
			method: "GET",
			headers: {},
			connection: { id: "c1" },
			plainHttpHost: "nas.local",
		});
		expect(plugin.confirmPlainHttp).toHaveBeenCalledTimes(1);
	});

	it("send https without any connection id", async () => {
		await connectorRequest({
			url: "https://s3.example.com/bucket",
			method: "HEAD",
			headers: {},
			connection: { id: "c1" },
			plainHttpHost: null,
		});
		expect(plugin.confirmPlainHttp).not.toHaveBeenCalled();
		expect(plugin.request.mock.calls[0][0]).toMatchObject({ plainHttpGrant: null });
	});
});

describe("connector downloads on Android", () => {
	const req = {
		url: "https://s3.example.com/b/a.epub",
		headers: {},
		connection: { id: "c1" },
		plainHttpHost: null,
		maxBytes: 1000,
	};

	it("hand native code the cap and drop the cached copy on discard", async () => {
		const answer = await connectorDownload(req);
		expect(plugin.download.mock.calls[0][0]).toMatchObject({
			url: req.url,
			maxBytes: 1000,
			plainHttpGrant: null,
		});
		if (!answer.ok) throw new Error("expected a file");
		expect(answer.file).toMatchObject({
			nativePath: "/cache/connector-downloads/x",
			size: 5,
			blob: null,
		});
		await answer.file.discard();
		expect(plugin.discard).toHaveBeenCalledWith({ path: "/cache/connector-downloads/x" });
	});

	it("pass an error answer on without a file", async () => {
		plugin.download.mockResolvedValueOnce({
			status: 403,
			contentType: null,
			path: null,
			body: "<Error/>",
		});
		await expect(connectorDownload(req)).resolves.toEqual({
			ok: false,
			status: 403,
			body: "<Error/>",
		});
	});

	it("name a file past the cap as too large, and a stop as cancelled", async () => {
		plugin.download.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "TOO_LARGE" }));
		await expect(connectorDownload(req)).rejects.toThrow("FILE_TOO_LARGE");

		const controller = new AbortController();
		plugin.download.mockImplementationOnce(async () => {
			controller.abort();
			throw Object.assign(new Error("x"), { code: "CANCELLED" });
		});
		await expect(connectorDownload({ ...req, signal: controller.signal })).rejects.toThrow(
			"CANCELLED",
		);
		expect(plugin.cancelDownload).toHaveBeenCalledTimes(1);
	});

	it("say nothing of the address when the network fails", async () => {
		plugin.download.mockRejectedValueOnce(new Error(`failed ${req.url}`));
		const err = await connectorDownload(req).catch((e: Error) => e);
		expect((err as Error).message).not.toContain("s3.example.com");
	});

	it("hand native code the inclusive range and cap, and decode the part", async () => {
		const answer = await connectorReadBytes({
			url: "https://s3.example.com/b/a.pdf",
			headers: {},
			connection: { id: "c1" },
			plainHttpHost: null,
			range: { offset: 10, length: 5 },
			maxBytes: 5,
		});
		expect(plugin.readBytes.mock.calls.at(-1)?.[0]).toMatchObject({
			rangeStart: 10,
			rangeEnd: 14,
			maxBytes: 5,
		});
		expect(new TextDecoder().decode(answer.bytes)).toBe("hello");
		expect(answer).toMatchObject({ status: 206, contentRange: "bytes 10-14/100", overflow: false });
	});

	it("say a part stopped while it loaded was cancelled, and a failed one only that the network failed", async () => {
		const stop = new AbortController();
		plugin.readBytes.mockImplementationOnce(async () => {
			stop.abort();
			return { status: 206, contentRange: "bytes 0-0/1", data: btoa("x") };
		});
		const req = {
			url: "https://s3.example.com/b/a.pdf",
			headers: {},
			connection: { id: "c1" },
			plainHttpHost: null,
			range: { offset: 0, length: 1 },
			maxBytes: 1,
		};
		await expect(connectorReadBytes({ ...req, signal: stop.signal })).rejects.toThrow("CANCELLED");
		plugin.readBytes.mockRejectedValueOnce(new Error("timeout at https://s3.example.com/b/a.pdf"));
		const failed = await connectorReadBytes(req).catch((err: Error) => err);
		expect(String(failed)).not.toContain("s3.example.com");
	});
});

describe("whole-file hashes on Android (LESE-425)", () => {
	const req = {
		url: "https://s3.example.com/b/a.cbz",
		headers: { authorization: "AWS4-HMAC-SHA256 x" },
		connection: { id: "c1" },
		plainHttpHost: null,
		total: 100,
	};

	it("are hashed natively: only the digest comes back, never the file's bytes", async () => {
		expect(hashesNatively).toBe(true);
		const answer = await connectorHashFile(req);
		const sent = plugin.hashFile.mock.calls[0][0];
		expect(sent).toMatchObject({ url: req.url, headers: req.headers, total: 100, progress: false });
		expect(sent).not.toHaveProperty("plainHttpHost");
		expect(answer).toEqual({
			status: 206,
			contentRange: "bytes 0-99/100",
			sha256: "ab".repeat(32),
			bytesRead: 100,
			overflow: false,
			body: "",
		});
	});

	it("refuse an empty, fractional or too large size before asking native code", async () => {
		for (const total of [0, -1, 2 * 1024 ** 3 + 1, 1.5])
			await expect(connectorHashFile({ ...req, total })).rejects.toThrow("Read refused");
		expect(plugin.hashFile).not.toHaveBeenCalled();
	});

	it("stop the native read when aborted, before it starts or while it runs", async () => {
		const early = new AbortController();
		early.abort();
		await expect(connectorHashFile({ ...req, signal: early.signal })).rejects.toThrow("CANCELLED");
		expect(plugin.hashFile).not.toHaveBeenCalled();

		const stop = new AbortController();
		plugin.hashFile.mockImplementationOnce(async () => {
			stop.abort();
			throw Object.assign(new Error("x"), { code: "CANCELLED" });
		});
		await expect(connectorHashFile({ ...req, signal: stop.signal })).rejects.toThrow("CANCELLED");
		const id = plugin.hashFile.mock.calls[0][0].id;
		expect(plugin.cancelHash).toHaveBeenCalledWith({ id });
	});

	it("name a native stop without an abort as cancelled, and a failure without the address", async () => {
		plugin.hashFile.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "CANCELLED" }));
		await expect(connectorHashFile(req)).rejects.toThrow("CANCELLED");
		plugin.hashFile.mockRejectedValueOnce(new Error(`timeout at ${req.url}`));
		const failed = await connectorHashFile(req).catch((err: Error) => err);
		expect(String(failed)).not.toContain("s3.example.com");
	});

	it("report progress only when asked, and only this hash's", async () => {
		const seen: number[] = [];
		plugin.hashFile.mockImplementationOnce(async (options) => {
			const listener = plugin.addListener.mock.calls[0][1];
			listener({ id: "someone-else", bytes: 5 });
			listener({ id: options.id as string, bytes: 50 });
			return {
				status: 206,
				contentRange: "bytes 0-99/100",
				sha256: "ab".repeat(32),
				bytesRead: 100,
			};
		});
		await connectorHashFile({ ...req, onBytes: (bytes) => seen.push(bytes) });
		expect(plugin.addListener.mock.calls[0][0]).toBe("hashProgress");
		expect(plugin.hashFile.mock.calls[0][0]).toMatchObject({ progress: true });
		expect(seen).toEqual([50]);
	});
});
