// @vitest-environment node
//
// Saved mixes through the sync route, against a real Postgres database.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import type { SyncPayload, SyncResponse, SyncSavedMix } from "@lesefluss/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncSavedMixes } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

describe.skipIf(!hasDb)("sync route saved mixes (integration)", () => {
	const userId = `test-mixes-${randomUUID().slice(0, 8)}`;
	const otherId = `test-mixes-other-${randomUUID().slice(0, 8)}`;

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values([
			{ id: userId, name: "Mixes", email: `${userId}@example.test` },
			{ id: otherId, name: "Other", email: `${otherId}@example.test` },
		]);
	});

	beforeEach(async () => {
		for (const id of [userId, otherId]) {
			await db.delete(syncSavedMixes).where(eq(syncSavedMixes.userId, id));
		}
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		for (const id of [userId, otherId]) {
			await db.delete(syncSavedMixes).where(eq(syncSavedMixes.userId, id));
			await db.delete(user).where(eq(user.id, id));
		}
	});

	async function push(savedMixes: SyncSavedMix[], as = userId) {
		const payload: SyncPayload = {
			books: [],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			savedMixes,
		};
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: as } },
		});
		return res.status;
	}

	async function pull(as = userId): Promise<SyncSavedMix[]> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync"),
			context: { user: { id: as } },
		});
		const data = (await res.json()) as SyncResponse;
		return data.savedMixes ?? [];
	}

	const night: SyncSavedMix = {
		mixId: "0b7a3c1e-2f4d-4a5b-9c6d-7e8f9a0b1c2d",
		name: "Rainy night",
		mix: '{"master":0.4,"layers":{"rain":0.6,"whales":0.2}}',
		deleted: false,
		createdAt: 1_000_000,
		updatedAt: 1_000_000,
	};

	test("a pushed mix comes back as it was sent, sounds the server does not know too, and only to its owner", async () => {
		expect(await push([night])).toBe(204);
		expect(await pull()).toEqual([night]);
		expect(await pull(otherId)).toEqual([]);
	});

	test("a deletion reaches the other devices as a tombstone", async () => {
		await push([night]);
		const gone = { ...night, deleted: true, updatedAt: 2_000_000 };
		await push([gone]);
		expect(await pull()).toEqual([gone]);
	});

	test("refuses a blank name, one too long, and a mix that is no mix", async () => {
		for (const bad of [{ name: "  " }, { name: "x".repeat(41) }, { mix: "garbage" }]) {
			expect(await push([{ ...night, ...bad }])).toBe(400);
		}
		expect(await pull()).toEqual([]);
	});
});
