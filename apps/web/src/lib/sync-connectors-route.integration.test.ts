// @vitest-environment node
//
// Connections through the sync route, against a real Postgres database.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import type { SyncConnector, SyncPayload, SyncResponse } from "@lesefluss/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncConnectors } from "~/db/schema";
import { purgeCloudData } from "~/lib/account-deletion";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
// This file makes more requests per user than the per-minute sync limit allows.
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

describe.skipIf(!hasDb)("sync route connectors (integration)", () => {
	const userId = `test-connectors-${randomUUID().slice(0, 8)}`;
	const otherId = `test-connectors-other-${randomUUID().slice(0, 8)}`;

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values([
			{ id: userId, name: "Conn", email: `${userId}@example.test` },
			{ id: otherId, name: "Other", email: `${otherId}@example.test` },
		]);
	});

	beforeEach(async () => {
		await db.delete(syncConnectors).where(eq(syncConnectors.userId, userId));
		await db.delete(syncConnectors).where(eq(syncConnectors.userId, otherId));
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		for (const id of [userId, otherId]) {
			await db.delete(syncConnectors).where(eq(syncConnectors.userId, id));
			await db.delete(user).where(eq(user.id, id));
		}
	});

	function post(body: unknown, as = userId) {
		return syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
			context: { user: { id: as } },
		});
	}

	async function push(extra: Partial<SyncPayload>, as = userId) {
		const payload: SyncPayload = {
			books: [],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			...extra,
		};
		const res = await post(payload, as);
		expect(res.ok).toBe(true);
	}

	async function pull(as = userId): Promise<SyncConnector[]> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync"),
			context: { user: { id: as } },
		});
		const data = (await res.json()) as SyncResponse;
		return [...(data.connectors ?? [])].sort((a, b) => a.connectorId.localeCompare(b.connectorId));
	}

	function conn(overrides: Partial<SyncConnector> = {}): SyncConnector {
		return {
			connectorId: "c0ffee0001",
			kind: "s3",
			label: "Comics bucket",
			displayHost: "abc.r2.cloudflarestorage.com",
			plainHttp: false,
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
			...overrides,
		};
	}

	const opds = conn({
		connectorId: "c0ffee0002",
		kind: "opds",
		label: "Komga",
		displayHost: "192.168.0.10:25600",
		plainHttp: true,
	});

	test("a pushed connection comes back on pull by label and host only", async () => {
		await push({ connectors: [conn(), opds] });
		expect(await pull()).toEqual([conn(), opds]);
	});

	test("a key, a password or an address pushed with it is never stored", async () => {
		const leaky = {
			...conn(),
			accessKeyId: "AKIAEXAMPLEKEY",
			secretAccessKey: "wJalrXUtnFEMI/K7MDENG",
			endpoint: "https://user:pass@abc.r2.cloudflarestorage.com/bucket",
			password: "hunter22",
		};
		await push({ connectors: [leaky as SyncConnector] });
		const pulled = await pull();
		expect(pulled).toEqual([conn()]);
		const stored = await db.select().from(syncConnectors).where(eq(syncConnectors.userId, userId));
		expect(JSON.stringify(stored)).not.toMatch(/AKIAEXAMPLEKEY|wJalrXUtnFEMI|hunter22|user:pass/);
	});

	test("a push without connections, as from an older app, leaves them intact", async () => {
		await push({ connectors: [conn()] });
		await push({});
		expect(await pull()).toEqual([conn()]);
	});

	test("a newer rename wins and an older push does not undo it", async () => {
		await push({ connectors: [conn()] });
		await push({ connectors: [conn({ label: "Renamed", updatedAt: 2_000 })] });
		await push({ connectors: [conn()] });
		expect(await pull()).toEqual([conn({ label: "Renamed", updatedAt: 2_000 })]);
	});

	test("who shared a connection is set once; an older push or a rename never clears it (LESE-368.4)", async () => {
		const shared = { sharedBy: otherId, sharedByConnectorId: "beef0001", sharedByName: "Other" };
		await push({ connectors: [conn({ ...shared })] });
		expect(await pull()).toEqual([conn({ ...shared })]);

		await push({ connectors: [conn({ label: "Renamed", updatedAt: 2_000 })] });
		await push({
			connectors: [
				conn({
					updatedAt: 3_000,
					sharedBy: "someone-else",
					sharedByConnectorId: "beef0002",
					sharedByName: "Eve",
				}),
			],
		});
		expect(await pull()).toEqual([conn({ ...shared, updatedAt: 3_000 })]);
		const [stored] = await db
			.select()
			.from(syncConnectors)
			.where(eq(syncConnectors.userId, userId));
		expect(stored).toMatchObject(shared);
	});

	test("a later push can mark an unmarked connection, and a name over 60 characters is refused", async () => {
		await push({ connectors: [conn()] });
		const shared = { sharedBy: otherId, sharedByConnectorId: "beef0001", sharedByName: "Other" };
		await push({ connectors: [conn({ ...shared, updatedAt: 2_000 })] });
		expect(await pull()).toEqual([conn({ ...shared, updatedAt: 2_000 })]);
		const res = await post({
			books: [],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			connectors: [conn({ ...shared, sharedByName: "x".repeat(61) })],
		});
		expect(res.status).toBe(400);
	});

	test("a removed connection stays removed when a device still holding it pushes it later", async () => {
		await push({ connectors: [conn()] });
		await push({ connectors: [conn({ deleted: true, updatedAt: 2_000 })] });
		await push({ connectors: [conn({ label: "Stale", updatedAt: 3_000 })] });
		expect(await pull()).toEqual([conn({ deleted: true, updatedAt: 2_000 })]);
	});

	test("each account sees only its own connections, under the same id", async () => {
		await push({ connectors: [conn()] });
		await push({ connectors: [conn({ label: "Theirs" })] }, otherId);
		expect((await pull()).map((r) => r.label)).toEqual(["Comics bucket"]);
		expect((await pull(otherId)).map((r) => r.label)).toEqual(["Theirs"]);
	});

	test("Clear cloud data removes the connections", async () => {
		await push({ connectors: [conn(), opds] });
		await db.transaction((tx) => purgeCloudData(tx, userId));
		expect(await pull()).toEqual([]);
	});

	test.each([
		["a host with credentials", { displayHost: "user:pass@abc.example" }],
		["a host with a scheme", { displayHost: "https://abc.example" }],
		["a host with a path", { displayHost: "abc.example/bucket?X-Amz-Signature=1" }],
		["an unknown kind", { kind: "webdav" }],
		["an overlong label", { label: "x".repeat(41) }],
	])("rejects %s with a 400 and stores nothing", async (_name, bad) => {
		const res = await post({
			books: [],
			settings: null,
			highlights: [],
			connectors: [{ ...conn(), ...bad }],
		});
		expect(res.status).toBe(400);
		expect(await pull()).toEqual([]);
	});
});
