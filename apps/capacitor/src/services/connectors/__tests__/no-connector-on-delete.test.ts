import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

vi.mock("@capacitor/preferences", () => ({
	Preferences: { get: vi.fn(async () => ({ value: null })), set: vi.fn(), remove: vi.fn() },
}));
vi.mock("../../sync/auth-client", () => ({
	SYNC_URL: "https://lesefluss.app",
	syncAuthClient: null,
}));
vi.mock("../../sync/session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../sync/session")>()),
	clearToken: vi.fn(async () => {}),
}));

const serverCalls: string[] = [];
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async (path: string) => {
		serverCalls.push(path);
		return Response.json({ ok: true });
	}),
}));

const connector = vi.hoisted(() => ({
	request: vi.fn(),
	download: vi.fn(),
	readBytes: vi.fn(),
	config: vi.fn(),
}));
vi.mock("../connector-http", async (importOriginal) => ({
	...(await importOriginal<typeof import("../connector-http")>()),
	connectorRequest: connector.request,
	connectorDownload: connector.download,
	connectorReadBytes: connector.readBytes,
}));
vi.mock("../secrets", async (importOriginal) => ({
	...(await importOriginal<typeof import("../secrets")>()),
	loadConnectorConfig: connector.config,
}));

const { removeBook } = await import("../../book-import/commit");
const { stopSyncingFile } = await import("../../sync/synced-files");
const { deleteAccount } = await import("../../sync/index");
const { deleteCollection } = await import("../../db/queries/collections");
const { removeConnection } = await import("../connections");

const fetchSpy = vi.fn(async () => new Response(null, { status: 500 }));

beforeEach(() => {
	raw.exec("DELETE FROM books");
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, is_active, added_at, deleted, position_unit, source_connector_id, source_path, source_sha256)
			 VALUES ('b1', 'A', 'pdf', 0, 0, 0, 0, 0, 'page', 'c0ffee01', 'comics/a.pdf', 'aa')`,
		)
		.run();
	serverCalls.length = 0;
	for (const fn of Object.values(connector)) fn.mockClear();
	fetchSpy.mockClear();
	vi.stubGlobal("fetch", fetchSpy);
});

function expectNoConnectorRequest() {
	expect(connector.request).not.toHaveBeenCalled();
	expect(connector.download).not.toHaveBeenCalled();
	expect(connector.readBytes).not.toHaveBeenCalled();
	expect(connector.config).not.toHaveBeenCalled();
	expect(fetchSpy).not.toHaveBeenCalled();
}

describe("leaving Lesefluss sends nothing to the user's storage (LESE-270.5)", () => {
	it("book delete removes the book and asks no connector", async () => {
		await removeBook({ id: "b1", filePath: null });
		const row = raw.prepare("SELECT deleted FROM books WHERE id = 'b1'").get() as {
			deleted: number;
		};
		expect(row.deleted).toBe(1);
		expectNoConnectorRequest();
	});

	it("Stop syncing asks only the Lesefluss server", async () => {
		await stopSyncingFile("aa");
		expect(serverCalls).toEqual(["/api/sync/originals/remove"]);
		expectNoConnectorRequest();
	});

	it("deleting a watched folder's collection asks no connector", async () => {
		raw.exec("DELETE FROM collections");
		raw.exec(
			"INSERT INTO collections (id, name, sort_order, source_connector_id, source_path, watched, created_at, updated_at) VALUES ('c2', 'Comics', 1, 'c0ffee01', 'comics/', 1, 1, 1)",
		);
		await deleteCollection("c2");
		expect(raw.prepare("SELECT deleted FROM collections WHERE id = 'c2'").get()).toEqual({
			deleted: 1,
		});
		expectNoConnectorRequest();
	});

	it("removing a connection forgets it here and asks the storage nothing", async () => {
		await removeConnection("c0ffee01");
		expectNoConnectorRequest();
		expect(serverCalls).toEqual([]);
	});

	it("account delete asks only the Lesefluss server", async () => {
		await deleteAccount("pw");
		expect(serverCalls).toEqual(["/api/account/delete"]);
		expectNoConnectorRequest();
	});
});
