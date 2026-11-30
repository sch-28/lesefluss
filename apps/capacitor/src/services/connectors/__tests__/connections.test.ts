import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorRow } from "../../db/schema";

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

const { listConnections, removeConnection, saveConnection } = await import("../connections");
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
