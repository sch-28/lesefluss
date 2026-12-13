import { describe, expect, it, vi } from "vitest";
import type { ConnectorRow } from "../../db/schema";

const rows: ConnectorRow[] = [];
vi.mock("../../db/queries", () => ({
	queries: { getAllConnectorsForSync: async () => rows },
}));

const { forThisDevice, withSharedFrom } = await import("../engine");
const { writeAccess } = await import("../../connectors/write-access");

const row = (over: Partial<ConnectorRow>): ConnectorRow => ({
	id: "a1b2c3d4e5f60001",
	kind: "s3",
	label: "Comics",
	displayHost: "comics.example.com",
	plainHttp: false,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
	sharedBy: null,
	sharedByConnectorId: null,
	sharedByName: null,
	...over,
});

describe("sending connections from this device", () => {
	it("marks a received one from its row and never trusts a mark the caller passes", async () => {
		rows.splice(
			0,
			rows.length,
			row({ id: "a1b2c3d4e5f60001" }),
			row({
				id: "a1b2c3d4e5f60002",
				sharedBy: "senderUser",
				sharedByConnectorId: "0123456789abcdef",
				sharedByName: "Mara",
			}),
			row({ id: "a1b2c3d4e5f60003", sharedBy: "senderUser" }),
		);
		const forged = { userId: "eve", connectorId: "eeeeeeeeeeeeeeee", name: "Eve" };
		expect(
			await withSharedFrom([
				{ id: "a1b2c3d4e5f60001", label: "Own", sharedFrom: forged },
				{ id: "a1b2c3d4e5f60002", label: "Received" },
				{ id: "a1b2c3d4e5f60003", label: "Half" },
			]),
		).toEqual([
			{ id: "a1b2c3d4e5f60001", label: "Own" },
			{
				id: "a1b2c3d4e5f60002",
				label: "Received",
				sharedFrom: { userId: "senderUser", connectorId: "0123456789abcdef", name: "Mara" },
			},
			{ id: "a1b2c3d4e5f60003", label: "Half" },
		]);
	});
});

describe("receiving connections on this device", () => {
	it("starts the storing test over for the id the keys were saved under", async () => {
		const saveReceived = vi.fn(async () => {});
		const engine = forThisDevice({ saveReceived } as unknown as Parameters<
			typeof forThisDevice
		>[0]);
		writeAccess.set("a1b2c3d4e5f60001", "store-and-remove");
		writeAccess.set("0123456789abcdef", "store-only");
		await engine.saveReceived("h", "a1b2c3d4e5f60001", {
			plainHttpConfirmed: false,
			remember: false,
		});
		expect(writeAccess.of("a1b2c3d4e5f60001")).toBe("untested");
		await engine.saveReceived("h", "a1b2c3d4e5f60009", {
			plainHttpConfirmed: false,
			remember: false,
			saveAs: "0123456789abcdef",
		});
		expect(writeAccess.of("0123456789abcdef")).toBe("untested");
		expect(saveReceived).toHaveBeenCalledTimes(2);
	});
});
