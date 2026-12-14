import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopConnectors } from "../../desktop";

const plugin = vi.hoisted(() => ({
	confirmPlainHttp: vi.fn(async (_: { address: string }) => ({ plainHttpGrant: "native-id-1" })),
	write: vi.fn(async (_: Record<string, unknown>) => ({ status: 200, etag: '"e1"', body: "" })),
}));
const shell = vi.hoisted(() => ({ current: null as Partial<DesktopConnectors> | null }));

vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => "android" },
	registerPlugin: () => plugin,
}));
vi.mock("../../desktop", () => ({
	getDesktopBridge: () => (shell.current ? { connectors: shell.current } : null),
}));
vi.mock("../../db/queries", () => ({
	queries: {
		getConnectors: vi.fn(async () => [
			{ id: "c1", kind: "s3", sharedBy: null },
			{ id: "shared", kind: "s3", sharedBy: "user-anna" },
		]),
	},
}));
vi.mock("../secrets", () => ({
	loadConnectorConfig: vi.fn(async () => ({
		kind: "s3",
		endpoint: "http://nas.local:9000",
		region: "auto",
		bucket: "books",
		prefix: "",
		pathStyle: true,
		accessKeyId: "AKIDEXAMPLE",
		secretAccessKey: "secretsecretsecret",
		plainHttpConfirmed: true,
	})),
}));

const { connectorWrite } = await import("../connector-write");

beforeEach(() => {
	plugin.write.mockClear();
	plugin.confirmPlainHttp.mockClear();
	shell.current = null;
});

describe("a write on Android (LESE-397.1)", () => {
	it("streams a file range from the app's storage, never the file's bytes over the bridge", async () => {
		await connectorWrite(
			"c1",
			{ op: "uploadPart", key: "a.cbz", uploadId: "u1", partNumber: 3, size: 5_000_000 },
			{
				nativeFile: { path: "/data/files/originals/a.cbz", offset: 10_000_000, length: 5_000_000 },
			},
		);
		const sent = plugin.write.mock.calls[0][0];
		expect(sent).toMatchObject({
			url: "http://nas.local:9000/books/a.cbz?partNumber=3&uploadId=u1",
			method: "PUT",
			plainHttpGrant: "native-id-1",
			filePath: "/data/files/originals/a.cbz",
			offset: 10_000_000,
			length: 5_000_000,
		});
		expect(sent).not.toHaveProperty("bodyBase64");
		expect(sent).not.toHaveProperty("bodyText");
		expect(plugin.confirmPlainHttp).toHaveBeenCalledWith({ address: "http://nas.local/" });
		expect((sent.headers as Record<string, string>).authorization).toMatch(/^AWS4-HMAC-SHA256/);
	});

	it("carries only a few bytes inline and refuses more", async () => {
		await connectorWrite(
			"c1",
			{ op: "putObject", key: "t", size: 3 },
			{ bytes: new Uint8Array([1, 2, 3]) },
		);
		expect(plugin.write.mock.calls[0][0]).toMatchObject({ method: "PUT", bodyBase64: "AQID" });
		await expect(
			connectorWrite(
				"c1",
				{ op: "putObject", key: "t", size: 100_000 },
				{ bytes: new Uint8Array(100_000) },
			),
		).rejects.toMatchObject({ kind: "refused" });
		expect(plugin.write).toHaveBeenCalledOnce();
	});

	it("maps the plugin's refusal and failures to the app's error kinds", async () => {
		plugin.write.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "REFUSED" }));
		await expect(
			connectorWrite("c1", { op: "deleteObject", key: "t" }, null),
		).rejects.toMatchObject({
			kind: "refused",
		});
		plugin.write.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "NETWORK" }));
		await expect(
			connectorWrite("c1", { op: "deleteObject", key: "t" }, null),
		).rejects.toMatchObject({
			kind: "network",
		});
	});

	it("never writes to a shared connection", async () => {
		await expect(
			connectorWrite("shared", { op: "deleteObject", key: "t" }, null),
		).rejects.toMatchObject({ kind: "refused" });
		expect(plugin.write).not.toHaveBeenCalled();
	});
});

describe("a write on the desktop (LESE-397.1)", () => {
	it("hands the op and bytes to the shell, which signs it with the keys it holds", async () => {
		const write = vi.fn(async () => ({ status: 200, etag: '"e1"', body: "" }));
		shell.current = { write };
		const bytes = new Uint8Array([1, 2]);
		const op = { op: "putObject" as const, key: "a.pdf", size: 2 };
		expect(await connectorWrite("c1", op, { bytes })).toEqual({
			status: 200,
			etag: '"e1"',
			body: "",
		});
		expect(write).toHaveBeenCalledWith({ connection: { id: "c1" }, op, body: bytes });
		expect(plugin.write).not.toHaveBeenCalled();
	});

	it("refuses when the shell is too old to write or is handed a file path", async () => {
		shell.current = {};
		await expect(
			connectorWrite("c1", { op: "deleteObject", key: "t" }, null),
		).rejects.toMatchObject({
			kind: "refused",
		});
		const write = vi.fn();
		shell.current = { write };
		await expect(
			connectorWrite(
				"c1",
				{ op: "putObject", key: "t", size: 1 },
				{ nativeFile: { path: "/etc/passwd", offset: 0, length: 1 } },
			),
		).rejects.toMatchObject({ kind: "refused" });
		expect(write).not.toHaveBeenCalled();
	});

	it("reads the shell's bare error codes", async () => {
		shell.current = {
			write: vi.fn(async () => {
				throw new Error(
					"Error invoking remote method 'connectors:write': Error: E_CONNECTOR_REFUSED",
				);
			}),
		};
		await expect(
			connectorWrite("c1", { op: "deleteObject", key: "t" }, null),
		).rejects.toMatchObject({
			kind: "refused",
		});
	});
});
