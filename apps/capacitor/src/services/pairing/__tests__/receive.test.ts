import type { PairOffered } from "@lesefluss/core/pairing";
import { describe, expect, it } from "vitest";
import type { ConnectorRow } from "../../db/schema";
import { type ReceiveDeps, saveReceived } from "../receive";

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
	...over,
});

function deps(
	rows: ConnectorRow[],
	connected: string[] = [],
	browserProblem: string | null = null,
) {
	const keys: Array<{ id: string; plainHttpConfirmed: boolean; remember: boolean }> = [];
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
