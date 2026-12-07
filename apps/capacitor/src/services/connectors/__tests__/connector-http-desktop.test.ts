import { s3ListUrl } from "@lesefluss/core/connectors";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopConnectorOpen, DesktopConnectors } from "../../desktop";

const shell = vi.hoisted(() => ({ current: null as DesktopConnectors | null }));
vi.mock("../../desktop", () => ({
	HAS_DESKTOP_BRIDGE: true,
	getDesktopBridge: () => (shell.current ? { connectors: shell.current } : null),
}));

import { draftUrlAllowed, urlAllowed } from "../../../../../desktop/src/main/connector-http";
import {
	connectorDownload,
	connectorReadBytes,
	connectorRequest,
	describeHttpError,
} from "../connector-http";
import { listFolderUrl, objectUrl, s3Source } from "../s3-source";
import { loadConnectorConfig, saveConnectorConfig } from "../secrets";
import type { S3Config } from "../types";

const s3: S3Config = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "auto",
	bucket: "books",
	prefix: "",
	pathStyle: true,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI-K7MDENG-bPxRfiCYEXAMPLEKEY",
	plainHttpConfirmed: false,
};

function fakeShell(
	chunks: Uint8Array[],
	head: Partial<Awaited<ReturnType<DesktopConnectors["open"]>>> = {},
) {
	const calls = { open: [] as DesktopConnectorOpen[], read: 0, cancel: [] as string[] };
	const connectors: DesktopConnectors = {
		save: vi.fn(async () => {}),
		get: vi.fn(async () => null),
		remove: vi.fn(async () => {}),
		clear: vi.fn(async () => {}),
		open: vi.fn(async (call: DesktopConnectorOpen) => {
			calls.open.push(call);
			return {
				status: 200,
				contentType: null,
				contentLength: null,
				contentRange: null,
				location: null,
				hasBody: true,
				...head,
			};
		}),
		read: vi.fn(async () => chunks[calls.read++] ?? null),
		cancel: vi.fn(async (stream: string) => void calls.cancel.push(stream)),
	};
	shell.current = connectors;
	return { calls, connectors };
}

beforeEach(() => {
	shell.current = null;
});

describe("requests on the desktop go through the shell", () => {
	it("names the connection and sends no credentials, only accept", async () => {
		const { calls } = fakeShell([new TextEncoder().encode("<feed/>")], {
			contentType: "application/atom+xml",
		});
		const res = await connectorRequest({
			connection: { id: "c1" },
			url: "https://komga.example.com/opds",
			method: "GET",
			headers: { accept: "application/atom+xml", authorization: "Basic eDp5" },
			plainHttpHost: null,
		});
		expect(res.status).toBe(200);
		expect(res.body).toBe("<feed/>");
		expect(res.headers.contentType).toBe("application/atom+xml");
		const [open] = calls.open;
		expect(open).toMatchObject({
			connection: { id: "c1" },
			url: "https://komga.example.com/opds",
			method: "GET",
			kind: "text",
			accept: "application/atom+xml",
			range: null,
		});
		expect(JSON.stringify(open)).not.toContain("Basic");
	});

	it("reads a range, telling a longer answer apart by one byte more", async () => {
		const { calls } = fakeShell([new Uint8Array(4).fill(7), new Uint8Array(1)], {
			status: 206,
			contentRange: "bytes 0-3/10",
		});
		const got = await connectorReadBytes({
			connection: { id: "c1" },
			url: "https://s3.example.com/books/a.cbz",
			headers: {},
			plainHttpHost: null,
			range: { offset: 0, length: 4 },
			maxBytes: 4,
		});
		expect(calls.open[0]).toMatchObject({
			kind: "bytes",
			maxBytes: 5,
			range: { offset: 0, length: 4 },
		});
		expect(got.bytes).toEqual(new Uint8Array(4).fill(7));
		expect(got.overflow).toBe(true);
		expect(got.contentRange).toBe("bytes 0-3/10");
	});

	it("downloads a file into a Blob for keep offline, and refuses one too large", async () => {
		fakeShell([new Uint8Array(3), new Uint8Array(3)]);
		const ok = await connectorDownload({
			connection: { id: "c1" },
			url: "https://s3.example.com/books/a.pdf",
			headers: {},
			plainHttpHost: null,
			maxBytes: 6,
		});
		expect(ok.ok && ok.file.blob?.size).toBe(6);
		const { calls } = fakeShell([new Uint8Array(4), new Uint8Array(4)]);
		await expect(
			connectorDownload({
				connection: { id: "c1" },
				url: "https://s3.example.com/books/a.pdf",
				headers: {},
				plainHttpHost: null,
				maxBytes: 6,
			}),
		).rejects.toThrow("FILE_TOO_LARGE");
		expect(calls.cancel).toHaveLength(1);
	});

	it("keeps every byte, in order, of a download larger than one Blob part", async () => {
		const MB = 1024 * 1024;
		const chunks = Array.from({ length: 5 }, (_, i) => new Uint8Array(9 * MB).fill(i + 1));
		fakeShell(chunks);
		const got = await connectorDownload({
			connection: { id: "c1" },
			url: "https://s3.example.com/books/a.cbz",
			headers: {},
			plainHttpHost: null,
			maxBytes: 45 * MB,
		});
		if (!got.ok || !got.file.blob) throw new Error("no file");
		const bytes = new Uint8Array(await got.file.blob.arrayBuffer());
		expect(bytes.byteLength).toBe(45 * MB);
		for (let i = 0; i < 5; i++) {
			expect(bytes[i * 9 * MB]).toBe(i + 1);
			expect(bytes[(i + 1) * 9 * MB - 1]).toBe(i + 1);
		}
	});

	it("cancels the shell's request when the reader is aborted", async () => {
		const { calls, connectors } = fakeShell([]);
		const abort = new AbortController();
		connectors.read = vi.fn(
			() =>
				new Promise<Uint8Array | null>((_, reject) =>
					abort.signal.addEventListener("abort", () => reject(new Error("E_CONNECTOR_NETWORK"))),
				),
		);
		const pending = connectorDownload({
			connection: { id: "c1" },
			url: "https://s3.example.com/books/a.pdf",
			headers: {},
			plainHttpHost: null,
			maxBytes: 100,
			signal: abort.signal,
		});
		await vi.waitFor(() => expect(connectors.read).toHaveBeenCalled());
		abort.abort();
		await expect(pending).rejects.toThrow("CANCELLED");
		expect(calls.cancel).toEqual([calls.open[0].stream]);
	});

	it("tells a refused request from a server that did not answer", async () => {
		const { connectors } = fakeShell([]);
		const req = {
			connection: { id: "c1" },
			url: "https://s3.example.com/books?list-type=2",
			method: "GET" as const,
			headers: {},
			plainHttpHost: null,
		};
		connectors.open = vi.fn(async () => {
			throw new Error("Error invoking remote method 'connectors:open': Error: E_CONNECTOR_REFUSED");
		});
		await expect(connectorRequest(req)).rejects.toMatchObject({ kind: "refused" });
		connectors.open = vi.fn(async () => {
			throw new Error("Error invoking remote method 'connectors:open': Error: E_CONNECTOR_NETWORK");
		});
		await expect(connectorRequest(req)).rejects.toMatchObject({ kind: "network" });
	});

	it("says to wait, not that the address is wrong, when the key tests for the minute are used up (LESE-395)", async () => {
		const { connectors } = fakeShell([]);
		connectors.open = vi.fn(async () => {
			throw new Error("Error invoking remote method 'connectors:open': Error: E_KEY_TEST_LIMIT");
		});
		const err = await connectorRequest({
			connection: { draft: s3 },
			url: s3ListUrl(s3),
			method: "GET" as const,
			headers: {},
			plainHttpHost: null,
		}).catch((e: unknown) => e);
		expect(err).toMatchObject({ kind: "limited" });
		expect(describeHttpError(err, "s3.example.com")).toEqual({
			ok: false,
			part: "limit",
			detail: "Too many tries. Wait a moment, then test again.",
		});
	});
});

describe("connections on the desktop", () => {
	it("are kept by the shell, and come back without their keys", async () => {
		const { connectors } = fakeShell([]);
		await saveConnectorConfig("c1", s3);
		expect(connectors.save).toHaveBeenCalledWith("c1", s3);
		connectors.get = vi.fn(async () => ({ ...s3, accessKeyId: "", secretAccessKey: "" }));
		expect(await loadConnectorConfig("c1")).toMatchObject({ bucket: "books", secretAccessKey: "" });
		connectors.get = vi.fn(async () => s3);
		expect(await loadConnectorConfig("c1")).toBeNull();
	});

	it("say so when the computer has no keyring", async () => {
		const { connectors } = fakeShell([]);
		connectors.save = vi.fn(async () => {
			throw new Error("Error invoking remote method 'connectors:save': Error: E_NO_KEYRING");
		});
		await expect(saveConnectorConfig("c1", s3)).rejects.toThrow(/no keyring/);
	});
});

describe("the URLs the app builds pass the shell's checks", () => {
	const nas: S3Config = {
		...s3,
		endpoint: "http://192.168.1.20:9000",
		prefix: "comics",
		plainHttpConfirmed: true,
	};

	it.each([
		["path-style", nas],
		["virtual-hosted", { ...s3, pathStyle: false, prefix: "comics" }],
	] as const)("for a %s bucket", (_name, config) => {
		expect(draftUrlAllowed(s3ListUrl(config), config)).not.toBeNull();
		expect(urlAllowed(listFolderUrl(config, "comics/", null), config)).not.toBeNull();
		expect(urlAllowed(listFolderUrl(config, "comics/a b [1]/", "tok/en=="), config)).not.toBeNull();
		expect(urlAllowed(objectUrl(config, "comics/x (1) #2 %'!*.cbz"), config)).not.toBeNull();
		expect(draftUrlAllowed(listFolderUrl(config, "comics/", null), config)).toBeNull();
	});

	it("lists through the shell with the keys it holds, naming only the connection", async () => {
		const { calls } = fakeShell([
			new TextEncoder().encode("<ListBucketResult><KeyCount>0</KeyCount></ListBucketResult>"),
		]);
		const held: S3Config = { ...nas, accessKeyId: "", secretAccessKey: "" };
		await s3Source("c1", held).list("comics/", null);
		const [open] = calls.open;
		expect(open.connection).toEqual({ id: "c1" });
		expect(urlAllowed(open.url, nas)).not.toBeNull();
		expect(JSON.stringify(open)).not.toMatch(/AWS4|authorization/i);
	});
});
