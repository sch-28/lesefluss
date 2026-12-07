import type { PairOffered } from "@lesefluss/core/pairing";
import { describe, expect, it } from "vitest";
import type { ConnectorRow } from "../../db/schema";
import { planAll, type ReceiveDeps, replaceText, saveReceived } from "../receive";

const offered = (over: Partial<PairOffered> = {}): PairOffered => ({
	id: "a1b2c3d4e5f60001",
	kind: "s3",
	label: "Books",
	displayHost: "books.s3.new.example",
	plainHttp: false,
	access: "own-key",
	config: {
		kind: "s3",
		endpoint: "https://s3.new.example",
		region: "auto",
		bucket: "books",
		prefix: "",
		pathStyle: false,
		accessKeyId: "",
		secretAccessKey: "",
		plainHttpConfirmed: false,
	},
	scope: "self",
	sharedFrom: null,
	...over,
});

const row = (over: Partial<ConnectorRow> = {}): ConnectorRow => ({
	id: "a1b2c3d4e5f60001",
	kind: "s3",
	label: "My books",
	displayHost: "books.s3.old.example",
	plainHttp: false,
	deleted: false,
	createdAt: 10,
	updatedAt: 20,
	sharedBy: null,
	sharedByConnectorId: null,
	sharedByName: null,
	...over,
});

function deps(
	rows: ConnectorRow[],
	connected: string[] = [],
	browserProblem: string | null = null,
) {
	const keys: Array<{
		id: string;
		plainHttpConfirmed: boolean;
		remember: boolean;
		saveAs?: string;
	}> = [];
	const put: ConnectorRow[] = [];
	const d: ReceiveDeps = {
		rows: async () => rows,
		connectedHere: async (id) => connected.includes(id),
		browserProblem: () => browserProblem,
		saveKeys: async (id, input) => {
			keys.push({ id, ...input });
		},
		putRow: async (r) => {
			put.push(r);
		},
		now: () => 100,
		senderName: "Mara",
	};
	return { d, keys, put };
}

const choice = (
	o: PairOffered,
	over: { plainHttpConfirmed?: boolean; replaceConfirmed?: boolean } = {},
) => ({
	offered: o,
	plainHttpConfirmed: over.plainHttpConfirmed ?? false,
	replaceConfirmed: over.replaceConfirmed ?? false,
});

describe("saving received connections", () => {
	it("creates a missing row with the sent id", async () => {
		const { d, keys, put } = deps([]);
		expect(await saveReceived([choice(offered())], true, d)).toEqual([
			{ id: "a1b2c3d4e5f60001", label: "Books", ok: true },
		]);
		expect(keys).toEqual([{ id: "a1b2c3d4e5f60001", plainHttpConfirmed: false, remember: true }]);
		expect(put[0]).toMatchObject({
			id: "a1b2c3d4e5f60001",
			label: "Books",
			displayHost: "books.s3.new.example",
			createdAt: 100,
		});
	});

	it("links up with a synced row of the same id, keeping its label", async () => {
		const { d, put } = deps([row()]);
		await saveReceived([choice(offered())], false, d);
		expect(put[0]).toMatchObject({ label: "My books", createdAt: 10, updatedAt: 100 });
	});

	it("refuses a removed connection and one of another kind", async () => {
		const removed = deps([row({ deleted: true })]);
		expect(await saveReceived([choice(offered())], false, removed.d)).toMatchObject([
			{ ok: false, problem: "You removed this connection; it stays removed" },
		]);
		expect(removed.keys).toEqual([]);
		const other = deps([row({ kind: "opds" })]);
		expect(await saveReceived([choice(offered())], false, other.d)).toMatchObject([{ ok: false }]);
		expect(other.keys).toEqual([]);
	});

	it("replaces this device's setup only after the second confirmation", async () => {
		const kept = deps([row()], ["a1b2c3d4e5f60001"]);
		expect(await saveReceived([choice(offered())], false, kept.d)).toMatchObject([
			{ ok: false, problem: "Kept the setup this device has" },
		]);
		expect(kept.keys).toEqual([]);
		const replaced = deps([row()], ["a1b2c3d4e5f60001"]);
		expect(
			await saveReceived([choice(offered(), { replaceConfirmed: true })], false, replaced.d),
		).toMatchObject([{ ok: true }]);
		expect(replaced.put[0]?.displayHost).toBe("books.s3.new.example");
	});

	it("saves plain http only when confirmed again here", async () => {
		const http = offered({ plainHttp: true, displayHost: "192.168.1.5:9000" });
		const refused = deps([]);
		expect(await saveReceived([choice(http)], false, refused.d)).toMatchObject([{ ok: false }]);
		expect(refused.keys).toEqual([]);
		const ok = deps([]);
		await saveReceived([choice(http, { plainHttpConfirmed: true })], false, ok.d);
		expect(ok.keys[0]?.plainHttpConfirmed).toBe(true);
		expect(ok.put[0]?.plainHttp).toBe(true);
	});

	it("refuses what the browser cannot reach and reports each connection", async () => {
		const { d, keys } = deps([], [], "OPDS catalogs connect in the Android and desktop apps.");
		const results = await saveReceived(
			[choice(offered()), choice(offered({ id: "a1b2c3d4e5f60002", label: "Two" }))],
			false,
			d,
		);
		expect(results.map((r) => r.ok)).toEqual([false, false]);
		expect(keys).toEqual([]);
	});

	it("a failed key save leaves no row and the others still save", async () => {
		const { d, put } = deps([]);
		const failing: ReceiveDeps = {
			...d,
			saveKeys: async (id, input) => {
				if (id === "a1b2c3d4e5f60001") throw new Error("No keyring");
				await d.saveKeys(id, input);
			},
		};
		const results = await saveReceived(
			[choice(offered()), choice(offered({ id: "a1b2c3d4e5f60002", label: "Two" }))],
			false,
			failing,
		);
		expect(results).toEqual([
			{ id: "a1b2c3d4e5f60001", label: "Books", ok: false, problem: "No keyring" },
			{ id: "a1b2c3d4e5f60002", label: "Two", ok: true },
		]);
		expect(put.map((r) => r.id)).toEqual(["a1b2c3d4e5f60002"]);
	});
});

describe("connections from another account", () => {
	const SENDER = "senderUserId01";
	const fromFriend = (over: Partial<PairOffered> = {}) =>
		offered({
			scope: "account",
			sharedFrom: { userId: SENDER, connectorId: "a1b2c3d4e5f60001", name: null },
			...over,
		});
	const received = (over: Partial<ConnectorRow> = {}) =>
		row({
			id: "ffffffffffff0001",
			label: "Mara's comics",
			sharedBy: SENDER,
			sharedByConnectorId: "a1b2c3d4e5f60001",
			sharedByName: "Mara",
			...over,
		});

	it("saves under an id of its own with who shared it, beside her own connection of the sender's id", async () => {
		const own = row();
		const { d, keys, put } = deps([own], [own.id]);
		const results = await saveReceived([choice(fromFriend())], false, d);
		const saved = put[0];
		// The result names the row it saved, so the saved test runs on that one and not on hers.
		expect(results).toEqual([{ id: saved?.id, label: "Books", ok: true }]);
		expect(saved?.id).toMatch(/^[0-9a-f]{16}$/);
		expect(saved?.id).not.toBe(own.id);
		expect(saved).toMatchObject({
			label: "Books",
			createdAt: 100,
			sharedBy: SENDER,
			sharedByConnectorId: "a1b2c3d4e5f60001",
			sharedByName: "Mara",
		});
		expect(keys).toEqual([
			{ id: "a1b2c3d4e5f60001", plainHttpConfirmed: false, remember: false, saveAs: saved?.id },
		]);
	});

	it("takes the sender from the pairing, never a name or id the payload carries", async () => {
		const { d, put } = deps([]);
		await saveReceived([choice(fromFriend())], false, { ...d, senderName: "  Mara\u0007 " });
		expect(put[0]?.sharedByName).toBe("Mara");
		const unnamed = deps([]);
		await saveReceived([choice(fromFriend())], false, { ...unnamed.d, senderName: null });
		expect(unnamed.put[0]?.sharedByName).toBeNull();
	});

	it("refuses one from another account without a known sender", async () => {
		const { d, keys } = deps([]);
		expect(await saveReceived([choice(fromFriend({ sharedFrom: null }))], false, d)).toMatchObject([
			{ ok: false, problem: "Who shared it is not known" },
		]);
		expect(keys).toEqual([]);
	});

	it("the same sender's same connection replaces the live one after a confirm, under its id", async () => {
		const live = received();
		const kept = deps([live], [live.id]);
		expect(await planAll([fromFriend()], kept.d)).toEqual(
			new Map([
				[
					"a1b2c3d4e5f60001",
					{
						kind: "replace",
						row: live,
						oldHost: "books.s3.old.example",
						newHost: "books.s3.new.example",
					},
				],
			]),
		);
		expect(await saveReceived([choice(fromFriend())], false, kept.d)).toMatchObject([
			{ ok: false, problem: "Kept the setup this device has" },
		]);
		expect(kept.keys).toEqual([]);

		const replaced = deps([live], [live.id]);
		await saveReceived([choice(fromFriend(), { replaceConfirmed: true })], false, replaced.d);
		expect(replaced.keys[0]?.saveAs).toBe(live.id);
		expect(replaced.put).toEqual([
			expect.objectContaining({
				id: live.id,
				label: "Mara's comics",
				displayHost: "books.s3.new.example",
				createdAt: 10,
				sharedBy: SENDER,
			}),
		]);
	});

	it("is received again under a new id after she removed it", async () => {
		const removed = received({ deleted: true });
		const { d, put } = deps([removed]);
		expect((await planAll([fromFriend()], d)).get("a1b2c3d4e5f60001")).toEqual({ kind: "new" });
		expect(await saveReceived([choice(fromFriend())], false, d)).toMatchObject([{ ok: true }]);
		expect(put[0]?.id).not.toBe(removed.id);
		expect(put[0]?.deleted).toBe(false);
	});

	it("never matches the same connection id from another sender", async () => {
		const fromOther = received({ sharedBy: "otherUser" });
		const { d, put } = deps([fromOther], [fromOther.id]);
		await saveReceived([choice(fromFriend())], false, d);
		expect(put[0]?.id).not.toBe(fromOther.id);
	});
});

describe("a received connection carried to her own device", () => {
	it("keeps who shared it, and the sent id", async () => {
		const sharedFrom = { userId: "senderUserId01", connectorId: "0123456789abcdef", name: "Mara" };
		const { d, keys, put } = deps([]);
		await saveReceived([choice(offered({ sharedFrom }))], false, d);
		expect(keys[0]).not.toHaveProperty("saveAs");
		expect(put[0]).toMatchObject({
			id: "a1b2c3d4e5f60001",
			sharedBy: "senderUserId01",
			sharedByConnectorId: "0123456789abcdef",
			sharedByName: "Mara",
		});
	});
});

describe("the replace line (LESE-377)", () => {
	it("says only the key changes when the address stays, and both addresses otherwise", () => {
		expect(replaceText({ oldHost: "localhost:9368", newHost: "localhost:9368" })).toBe(
			"Same address (localhost:9368), only the key changes",
		);
		expect(replaceText({ oldHost: "s3.old.example", newHost: "s3.new.example" })).toBe(
			"Now s3.old.example, then s3.new.example",
		);
	});
});
