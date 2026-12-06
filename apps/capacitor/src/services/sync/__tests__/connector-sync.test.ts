import { CONNECTORS_PUSH_MAX } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import type { ConnectorRow } from "../../db/schema";
import { buildConnectorMerge, connectorToSync, pushableConnectors } from "../connector-sync";

const row = (id: string, updatedAt: number, label = "NAS"): ConnectorRow => ({
	id,
	kind: "s3",
	label,
	displayHost: "nas.local:9000",
	plainHttp: false,
	deleted: false,
	createdAt: 1,
	updatedAt,
	sharedBy: null,
	sharedByConnectorId: null,
	sharedByName: null,
});

describe("buildConnectorMerge", () => {
	it("takes a newer server row and keeps a newer local one", () => {
		const merge = buildConnectorMerge(
			[row("aaaa1111", 100), row("bbbb2222", 300)],
			[
				connectorToSync(row("aaaa1111", 200, "Renamed")),
				connectorToSync(row("bbbb2222", 200, "Older")),
				connectorToSync(row("cccc3333", 50)),
			],
		);
		expect(merge.upserts.map((r) => [r.id, r.label])).toEqual([
			["aaaa1111", "Renamed"],
			["cccc3333", "NAS"],
		]);
		expect(merge.deletes).toEqual([]);
	});

	it("a server tombstone removes the local row whatever its stamp", () => {
		const tombstone = { ...connectorToSync(row("aaaa1111", 1)), deleted: true };
		const merge = buildConnectorMerge(
			[row("aaaa1111", 999)],
			[tombstone, { ...tombstone, connectorId: "dddd4444" }],
		);
		expect(merge.deletes).toEqual(["aaaa1111"]);
		expect(merge.upserts).toEqual([]);
	});

	it("a local tombstone wins over a live server row until it is pushed", () => {
		const merge = buildConnectorMerge(
			[{ ...row("aaaa1111", 10), deleted: true }],
			[connectorToSync(row("aaaa1111", 500))],
		);
		expect(merge.upserts).toEqual([]);
	});

	it("refuses a row that carries an address or a credential", () => {
		const good = connectorToSync(row("aaaa1111", 10));
		const merge = buildConnectorMerge(
			[],
			[
				{ ...good, displayHost: "u:p@nas.local" },
				{ ...good, displayHost: "nas.local/path" },
				{ ...good, kind: "webdav" },
				{ nonsense: true },
			],
		);
		expect(merge).toEqual({ upserts: [], deletes: [], rejected: 4 });
	});
});

describe("pushableConnectors", () => {
	it("pushes tombstones, keeps invalid rows local and caps the batch at the newest", () => {
		const rows = [
			...Array.from({ length: CONNECTORS_PUSH_MAX + 5 }, (_, i) =>
				row(`${String(i).padStart(8, "0")}`, i + 10),
			),
			{ ...row("eeee5555", 5000), deleted: true },
			{ ...row("ffff6666", 6000), displayHost: "bad host" },
		];
		const { connectors, rejected } = pushableConnectors(rows);
		expect(rejected).toBe(1);
		expect(connectors).toHaveLength(CONNECTORS_PUSH_MAX);
		expect(connectors[0]).toMatchObject({ connectorId: "eeee5555", deleted: true });
	});

	it("never pushes a credential a label quotes", () => {
		const [pushed] = pushableConnectors([
			row("aaaa1111", 1, "https://jan:pw@nas.local"),
		]).connectors;
		expect(pushed.label).toBe("https://nas.local");
		expect(Object.keys(pushed).sort()).toEqual([
			"connectorId",
			"createdAt",
			"deleted",
			"displayHost",
			"kind",
			"label",
			"plainHttp",
			"updatedAt",
		]);
	});
});

describe("who shared a connection, in the sync", () => {
	const shared = {
		sharedBy: "senderUser",
		sharedByConnectorId: "cccc3333cccc3333",
		sharedByName: "Mara",
	};

	it("pushes the fields only for a received connection", () => {
		expect(connectorToSync(row("aaaa1111", 1))).not.toHaveProperty("sharedBy");
		expect(connectorToSync({ ...row("aaaa1111", 1), ...shared })).toMatchObject(shared);
	});

	it("fills them from the server once and keeps local ones", () => {
		const fromServer = buildConnectorMerge(
			[row("aaaa1111", 1)],
			[connectorToSync({ ...row("aaaa1111", 5), ...shared })],
		);
		expect(fromServer.upserts[0]).toMatchObject(shared);

		const kept = buildConnectorMerge(
			[{ ...row("aaaa1111", 1), ...shared }],
			[connectorToSync(row("aaaa1111", 5, "Renamed"))],
		);
		expect(kept.upserts[0]).toMatchObject({ label: "Renamed", ...shared });
	});

	it("fills them from a server row that is not newer, and changes nothing else", () => {
		const mine = row("aaaa1111", 5, "Mine");
		const merged = buildConnectorMerge(
			[mine],
			[connectorToSync({ ...row("aaaa1111", 3, "Older"), ...shared })],
		);
		expect(merged.upserts).toEqual([{ ...mine, ...shared }]);
	});

	it("never overwrites a set mark from a server row that is not newer", () => {
		const mine = { ...row("aaaa1111", 5), ...shared };
		const other = {
			sharedBy: "someoneElse",
			sharedByConnectorId: "dddd4444dddd4444",
			sharedByName: "Eve",
		};
		const merged = buildConnectorMerge(
			[mine],
			[connectorToSync({ ...row("aaaa1111", 3), ...other })],
		);
		expect(merged.upserts).toEqual([]);
		expect(
			buildConnectorMerge([row("aaaa1111", 5)], [connectorToSync(row("aaaa1111", 3))]).upserts,
		).toEqual([]);
	});
});
