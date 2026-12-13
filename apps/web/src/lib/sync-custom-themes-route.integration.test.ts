// @vitest-environment node
//
// Custom themes through the sync route, against a real Postgres database.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import type { SyncCustomTheme, SyncPayload, SyncResponse } from "@lesefluss/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncCustomThemes } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

describe.skipIf(!hasDb)("sync route custom themes (integration)", () => {
	const userId = `test-themes-${randomUUID().slice(0, 8)}`;
	const otherId = `test-themes-other-${randomUUID().slice(0, 8)}`;

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values([
			{ id: userId, name: "Themes", email: `${userId}@example.test` },
			{ id: otherId, name: "Other", email: `${otherId}@example.test` },
		]);
	});

	beforeEach(async () => {
		for (const id of [userId, otherId]) {
			await db.delete(syncCustomThemes).where(eq(syncCustomThemes.userId, id));
		}
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		for (const id of [userId, otherId]) {
			await db.delete(syncCustomThemes).where(eq(syncCustomThemes.userId, id));
			await db.delete(user).where(eq(user.id, id));
		}
	});

	async function push(customThemes: SyncCustomTheme[], as = userId) {
		const payload: SyncPayload = {
			books: [],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			customThemes,
		};
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
	}

	async function pull(as = userId): Promise<SyncCustomTheme[]> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync"),
			context: { user: { id: as } },
		});
		const data = (await res.json()) as SyncResponse;
		return data.customThemes ?? [];
	}

	const dusk: SyncCustomTheme = {
		themeId: "custom:0b7a3c1e-2f4d-4a5b-9c6d-7e8f9a0b1c2d",
		name: "Dusk",
		mode: "dark",
		colors: { background: "#101418", foreground: "#e6e1d8", surface: "#1a2026", accent: "#7fb0d8" },
		deleted: false,
		createdAt: 1_000_000,
		updatedAt: 1_000_000,
	};
	const murky: SyncCustomTheme = {
		...dusk,
		themeId: "custom:1c8b4d2f-3a5e-4b6c-8d7e-9f0a1b2c3d4e",
		name: "Murky",
		mode: "light",
		colors: { background: "#808080", foreground: "#8a8a8a", surface: "#7a7a7a", accent: "#336699" },
	};

	test("a pushed theme comes back on a pull as it was sent, a hard-to-read one too, and only to its owner", async () => {
		await push([dusk, murky]);
		const pulled = [...(await pull())].sort((a, b) => a.name.localeCompare(b.name));
		expect(pulled).toEqual([dusk, murky]);
		expect(await pull(otherId)).toEqual([]);
	});

	test("a deletion reaches the other devices as a tombstone", async () => {
		await push([dusk]);
		await push([{ ...dusk, deleted: true, updatedAt: 2_000_000 }]);
		expect(await pull()).toEqual([{ ...dusk, deleted: true, updatedAt: 2_000_000 }]);
	});
});
