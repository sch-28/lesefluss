// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorRow } from "../schema";
import { connectors } from "../schema";
import { createTestDb } from "./test-db";

const { db, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const q = await import("../queries/connectors");

const row = (over: Partial<ConnectorRow> = {}): ConnectorRow => ({
	id: "0123456789abcdef",
	kind: "s3",
	label: "Comics",
	displayHost: "comics.example.com",
	plainHttp: false,
	deleted: false,
	createdAt: 1000,
	updatedAt: 1000,
	...over,
});

describe("connector queries", () => {
	beforeEach(async () => {
		await db.delete(connectors);
	});

	it("lists live rows only, oldest first, while the sync sees tombstones too", async () => {
		await q.putConnector(row({ id: "b".repeat(16), createdAt: 2000 }));
		await q.putConnector(row({ id: "a".repeat(16), createdAt: 1000 }));
		await q.tombstoneConnector("b".repeat(16), 3000);

		expect((await q.getConnectors()).map((r) => r.id)).toEqual(["a".repeat(16)]);
		const all = await q.getAllConnectorsForSync();
		expect(all.find((r) => r.id === "b".repeat(16))).toMatchObject({
			deleted: true,
			updatedAt: 3000,
		});
	});

	it("putConnector on a known id keeps kind and createdAt", async () => {
		await q.putConnector(row());
		await q.putConnector(row({ kind: "opds", label: "Renamed", createdAt: 9999, updatedAt: 2000 }));
		expect(await q.getConnectors()).toEqual([row({ label: "Renamed", updatedAt: 2000 })]);
	});

	it("upsertConnectors keeps the newer row", async () => {
		await q.putConnector(row({ label: "Local", updatedAt: 2000 }));
		await q.upsertConnectors([row({ label: "Older", updatedAt: 1500 })]);
		expect((await q.getConnectors())[0].label).toBe("Local");
		await q.upsertConnectors([row({ label: "Newer", updatedAt: 2500 })]);
		expect((await q.getConnectors())[0].label).toBe("Newer");
	});

	it("hardDeleteConnectors removes the rows across chunks", async () => {
		const ids = Array.from({ length: 150 }, (_, i) => i.toString(16).padStart(16, "0"));
		await q.upsertConnectors(ids.map((id) => row({ id })));
		await q.hardDeleteConnectors(ids.slice(0, 149));
		expect((await q.getAllConnectorsForSync()).map((r) => r.id)).toEqual([ids[149]]);
	});
});
