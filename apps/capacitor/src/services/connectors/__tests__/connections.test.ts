import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, ConnectorRow } from "../../db/schema";

const rows = new Map<string, ConnectorRow>();

vi.mock("../../db/queries", () => ({
	queries: {
		getConnectors: vi.fn(async () => [...rows.values()].filter((r) => !r.deleted)),
		getAllConnectorsForSync: vi.fn(async () => [...rows.values()]),
		putConnector: vi.fn(async (row: ConnectorRow) => {
			rows.set(row.id, row);
		}),
		tombstoneConnector: vi.fn(async (id: string) => {
			const row = rows.get(id);
			if (row) rows.set(id, { ...row, deleted: true, updatedAt: row.updatedAt + 1 });
		}),
	},
}));

const { connectionBooks, listConnections, removeConnection, saveConnection, testConnection } =
	await import("../connections");
const { loadConnectorConfig } = await import("../secrets");
const { secureGet } = await import("../secure-store");

const config = {
	kind: "opds" as const,
	catalogUrl: "http://nas.local:8080/opds",
	username: "jan",
	password: "hunter2-long",
	plainHttpConfirmed: true,
};

beforeEach(() => rows.clear());

describe("a saved connection", () => {
	it("keeps the address and password only in the secure store; the row holds the host", async () => {
		const row = await saveConnection({ config, label: "" });
		expect(row).toMatchObject({ kind: "opds", label: "nas.local:8080", plainHttp: true });
		expect(JSON.stringify(row)).not.toMatch(/hunter2|"jan"|\/opds|http:/);
		expect(await loadConnectorConfig(row.id)).toEqual(config);
		expect(await listConnections()).toEqual([
			{ ...row, connectedHere: true, keysRemembered: true },
		]);
	});

	it("shows as not connected here when another device added it", async () => {
		const row = await saveConnection({ config, label: "NAS" });
		rows.set("zzzz9999", { ...row, id: "zzzz9999" });
		const listed = await listConnections();
		expect(listed.find((c) => c.id === "zzzz9999")?.connectedHere).toBe(false);
	});

	it("is set up here under the same id, and refuses a removed one", async () => {
		const row = await saveConnection({ config, label: "NAS" });
		rows.set("zzzz9999", { ...row, id: "zzzz9999" });
		const setUp = await saveConnection({ config, label: "NAS", existingId: "zzzz9999" });
		expect(setUp.id).toBe("zzzz9999");
		await removeConnection("zzzz9999");
		await expect(saveConnection({ config, label: "NAS", existingId: "zzzz9999" })).rejects.toThrow(
			/removed/,
		);
	});

	it("removing it deletes the credentials and tombstones the row", async () => {
		const row = await saveConnection({ config, label: "NAS" });
		await removeConnection(row.id);
		expect(await secureGet(`connector:${row.id}`)).toBeNull();
		expect(rows.get(row.id)?.deleted).toBe(true);
		expect(await listConnections()).toEqual([]);
	});

	it("does not save an unconfirmed plain-http connection", async () => {
		await expect(
			saveConnection({ config: { ...config, plainHttpConfirmed: false }, label: "" }),
		).rejects.toThrow(/plain http/);
		expect(rows.size).toBe(0);
	});
});

describe("forgetting a connection's keys", () => {
	it("drops this device's keys and keeps the connection everywhere", async () => {
		const { forgetConnectionKeys } = await import("../connections");
		const row = await saveConnection({ config, label: "NAS" });
		await forgetConnectionKeys(row.id);
		expect(await secureGet(`connector:${row.id}`)).toBeNull();
		expect(rows.get(row.id)?.deleted).toBe(false);
		expect(await listConnections()).toEqual([
			{ ...row, connectedHere: false, keysRemembered: false },
		]);
	});
});

describe("Test connection", () => {
	const s3 = {
		kind: "s3" as const,
		endpoint: "http://192.168.1.20:9000",
		region: "us-east-1",
		bucket: "comics",
		prefix: "",
		pathStyle: false,
		accessKeyId: "AKIDEXAMPLE",
		secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
		plainHttpConfirmed: true,
	};

	it("answers a failure that throws as a failed test, never a rejection", async () => {
		const digest = vi
			.spyOn(globalThis.crypto.subtle, "digest")
			.mockRejectedValue(new Error("no hashing here"));
		try {
			expect(await testConnection(s3)).toEqual({
				ok: false,
				part: "response",
				detail: "The test failed: no hashing here",
			});
		} finally {
			digest.mockRestore();
		}
	});

	it("labels an IP endpoint by its own host, not a bucket subdomain of it", async () => {
		const row = await saveConnection({ config: s3, label: "" });
		expect(row.label).toBe("192.168.1.20:9000");
	});
});

describe("the books a connection streams (LESE-370)", () => {
	const book = (id: string, over: Partial<Book>) =>
		({
			id,
			deleted: false,
			sourceConnectorId: "c1",
			sourcePath: `comics/${id}.cbz`,
			filePath: null,
			positionUnit: "page",
			...over,
		}) as Book;

	it("counts its books and picks those with no copy here", () => {
		const streamed = book("s", {});
		const downloaded = book("d", { filePath: "/files/d.cbz" });
		const text = book("t", { positionUnit: "word" });
		const other = book("o", { sourceConnectorId: "c2" });
		const gone = book("g", { deleted: true });
		const { fromIt, notDownloaded } = connectionBooks({ id: "c1" }, [
			streamed,
			downloaded,
			text,
			other,
			gone,
		]);
		expect(fromIt.map((b) => b.id)).toEqual(["s", "d", "t"]);
		expect(notDownloaded.map((b) => b.id)).toEqual(["s"]);
	});

	it("keeps the copies a received connection streams for its sharer's books apart, never to remove (LESE-377)", () => {
		const received = { id: "row-9", sharedBy: "owen", sharedByConnectorId: "owen-c1" };
		const asCopy = (id: string, over: Partial<Book> = {}) =>
			book(id, {
				sourceConnectorId: null,
				sourcePath: null,
				isCopy: true,
				copyOwnerId: "owen",
				copyConnectorId: "owen-c1",
				copyPath: `comics/${id}.cbz`,
				...over,
			});
		const streamedCopy = asCopy("cs");
		const keptCopy = asCopy("ck", { filePath: "/files/ck.cbz" });
		const otherSharer = asCopy("cm", { copyOwnerId: "mallory" });
		const sameIdOwn = book("own", { sourceConnectorId: "owen-c1" });
		const listBook = book("ls", { sourceConnectorId: "row-9", sourcePath: "comics/ls.cbz" });
		const { fromIt, notDownloaded, copies } = connectionBooks(received, [
			streamedCopy,
			keptCopy,
			otherSharer,
			sameIdOwn,
			listBook,
		]);
		expect(copies.map((b) => b.id)).toEqual(["cs", "ck"]);
		expect(fromIt.map((b) => b.id)).toEqual(["ls"]);
		expect(notDownloaded.map((b) => b.id)).toEqual(["ls"]);
		expect(connectionBooks({ id: "owen-c1" }, [streamedCopy]).copies).toEqual([]);
	});
});
