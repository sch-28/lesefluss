// @vitest-environment node
import {
	parseAmbienceMix,
	SERVER_SYNC_CAPABILITIES,
	SyncPushSchema,
	type SyncResponse,
	serializeAmbienceMix,
} from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

type Device = { library: ReturnType<typeof createTestDb>; prefs: Map<string, string> };
const on = vi.hoisted(() => ({ device: null as unknown as Device }));

vi.mock("../../db/index", () => ({
	get db() {
		return on.device.library.db;
	},
	writeTransaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(on.device.library.db),
}));
vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: async ({ key }: { key: string }) => ({ value: on.device.prefs.get(key) ?? null }),
		set: async ({ key, value }: { key: string; value: string }) => {
			on.device.prefs.set(key, value);
		},
		remove: async ({ key }: { key: string }) => {
			on.device.prefs.delete(key);
		},
	},
}));
vi.mock("../../../test-hooks/sync", () => ({ exposeRemoteSettingsApply: () => {} }));
vi.mock("../auth-client", () => ({ SYNC_URL: "https://lesefluss.app", syncAuthClient: null }));
vi.mock("../session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../session")>()),
	isSyncReady: async () => true,
	hasCompletedPull: () => true,
	hasAdoptedServerSettings: async () => true,
}));
vi.mock("../../telemetry", () => ({ reportEvent: () => {}, errorMessage: String }));

/** The account's settings row, kept the way `upsertSyncSettings` keeps it. */
const server = vi.hoisted(() => ({
	row: null as Record<string, unknown> | null,
	predatesAmbience: false,
}));
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: async (_path: string, options?: { body?: string }) => {
		if (options?.body) {
			const pushed: Record<string, unknown> | null | undefined = SyncPushSchema.parse(
				JSON.parse(options.body),
			).settings;
			if (pushed && server.predatesAmbience) delete pushed.ambienceMix;
			if (pushed && Number(pushed.updatedAt) > Number(server.row?.updatedAt ?? 0)) {
				server.row = { ...server.row, ...pushed };
			}
			return Response.json({ books: [], settingsUpdatedAt: null });
		}
		return Response.json({
			books: [],
			settings: server.row as SyncResponse["settings"],
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
		} satisfies SyncResponse);
	},
}));

const keepPlaying = vi.hoisted(() => vi.fn());
vi.mock("../../ambience/ambience", () => ({ ambience: { keepPlaying } }));

const { pullSync, pushSync } = await import("../index");
const { getSettings, saveSettings } = await import("../../db/queries/settings");
const { recordServerTime } = await import("../server-clock");
recordServerTime({ serverTime: 0, sentAt: 0, receivedAt: 0 });

const MIX = serializeAmbienceMix({ master: 0.7, layers: { rain: 0.6, whales: 0.2 } });

let phone: Device;
let tablet: Device;

beforeEach(async () => {
	server.row = null;
	server.predatesAmbience = false;
	phone = { library: createTestDb(), prefs: new Map() };
	tablet = { library: createTestDb(), prefs: new Map() };
	for (const device of [phone, tablet]) {
		on.device = device;
		await getSettings();
		await saveSettings({ wpm: 300 }, 1_000);
	}
});
afterEach(() => {
	phone.library.close();
	tablet.library.close();
});

describe("the ambience mix across devices", () => {
	it("arrives on the second device, and switching it on stays on the first", async () => {
		on.device = phone;
		await saveSettings({ ambienceMix: MIX }, 2_000);
		await saveSettings({ ambienceOn: true });
		await pushSync(new Set());

		on.device = tablet;
		await pullSync();
		const settings = await getSettings();
		expect(settings).toMatchObject({ ambienceMix: MIX, ambienceOn: false, updatedAt: 2_000 });
		expect(parseAmbienceMix(settings.ambienceMix)).toEqual({
			master: 0.7,
			layers: { rain: 0.6, whales: 0.2 },
		});
		expect(server.row).not.toHaveProperty("ambienceOn");
	});

	it("emptied elsewhere, it stops here, and the next mix waits for a Start", async () => {
		on.device = phone;
		await saveSettings({ ambienceMix: MIX }, 2_000);
		await saveSettings({ ambienceOn: true });
		const empty = serializeAmbienceMix({ master: 0.7, layers: {} });
		server.row = { wpm: 300, ambienceMix: empty, updatedAt: 3_000 };
		await pullSync();
		expect(await getSettings()).toMatchObject({ ambienceMix: empty, ambienceOn: false });

		await saveSettings({ ambienceOn: true });
		server.row = { wpm: 300, ambienceMix: MIX, updatedAt: 4_000 };
		await pullSync();
		expect(await getSettings()).toMatchObject({ ambienceMix: MIX, ambienceOn: false });
	});

	it("changed elsewhere, it keeps playing here", async () => {
		on.device = phone;
		await saveSettings({ ambienceMix: MIX }, 2_000);
		await saveSettings({ ambienceOn: true });
		const other = serializeAmbienceMix({ master: 0.7, layers: { fire: 0.4 } });
		server.row = { wpm: 300, ambienceMix: other, updatedAt: 3_000 };
		await pullSync();
		expect(await getSettings()).toMatchObject({ ambienceMix: other, ambienceOn: true });
	});

	it("tells the player before another mix is stored, and only about another mix", async () => {
		on.device = phone;
		await saveSettings({ ambienceMix: MIX }, 2_000);
		keepPlaying.mockClear();
		server.row = { wpm: 500, ambienceMix: MIX, updatedAt: 3_000 };
		await pullSync();
		expect(keepPlaying).not.toHaveBeenCalled();
		const other = serializeAmbienceMix({ master: 0.7, layers: { fire: 0.4 } });
		let storedThen: Promise<unknown> | null = null;
		keepPlaying.mockImplementationOnce(() => {
			storedThen = getSettings().then(({ ambienceMix }) => ambienceMix);
		});
		server.row = { wpm: 500, ambienceMix: other, updatedAt: 4_000 };
		await pullSync();
		expect(keepPlaying.mock.calls).toEqual([[other]]);
		expect(await storedThen).toBe(MIX);
	});

	it("a device that never set a mix does not blank the account's with another setting", async () => {
		on.device = phone;
		await saveSettings({ ambienceMix: MIX }, 2_000);
		await pushSync(new Set());

		on.device = tablet;
		await saveSettings({ wpm: 420 }, 3_000);
		await pushSync(new Set());
		expect(server.row).toMatchObject({ wpm: 420, ambienceMix: MIX });
	});

	it("reaches a device that already holds the account's revision, and leaves that revision", async () => {
		on.device = phone;
		await saveSettings({ ambienceMix: MIX }, 2_000);
		await pushSync(new Set());

		on.device = tablet;
		await saveSettings({ wpm: 420 }, 2_000);
		await pullSync();
		expect(await getSettings()).toMatchObject({ ambienceMix: MIX, wpm: 420, updatedAt: 2_000 });
	});

	it("an older mix on the account does not replace a newer one here", async () => {
		server.row = { wpm: 300, ambienceMix: MIX, updatedAt: 1_500 };
		on.device = phone;
		const newer = serializeAmbienceMix({ master: 0.1, layers: {} });
		await saveSettings({ ambienceMix: newer }, 2_000);
		await pullSync();
		expect((await getSettings()).ambienceMix).toBe(newer);
	});

	it("a server without the mix, or with null for it, syncs the rest and never writes null", async () => {
		server.predatesAmbience = true;
		on.device = phone;
		await saveSettings({ ambienceMix: MIX, wpm: 500 }, 2_000);
		await pushSync(new Set());
		expect(server.row).toMatchObject({ wpm: 500 });
		expect(server.row).not.toHaveProperty("ambienceMix");

		server.row = { ...server.row, wpm: 550, updatedAt: 3_000 };
		await pullSync();
		expect(await getSettings()).toMatchObject({ wpm: 550, ambienceMix: MIX });

		server.row = { ...server.row, wpm: 600, ambienceMix: null, updatedAt: 4_000 };
		await pullSync();
		expect(await getSettings()).toMatchObject({ wpm: 600, ambienceMix: MIX });
	});

	it("a mix made before signing in, or under an older app's later change, still reaches the other devices", async () => {
		server.row = { wpm: 550, updatedAt: 3_000 };
		on.device = phone;
		await saveSettings({ ambienceMix: MIX }, 2_000);
		await pullSync();
		await pushSync(new Set());
		expect(server.row).toMatchObject({ wpm: 550, ambienceMix: MIX });

		on.device = tablet;
		await pullSync();
		expect(await getSettings()).toMatchObject({ wpm: 550, ambienceMix: MIX });
	});
});
