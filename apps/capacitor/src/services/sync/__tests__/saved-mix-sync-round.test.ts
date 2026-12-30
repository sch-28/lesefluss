// @vitest-environment node
import {
	SERVER_SYNC_CAPABILITIES,
	SyncPushSchema,
	type SyncResponse,
	type SyncSavedMix,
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

/** The account's mixes, kept the way `upsertSyncSavedMixes` keeps them. */
const server = vi.hoisted(() => ({ mixes: new Map<string, SyncSavedMix>(), predatesMixes: false }));
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: async (_path: string, options?: { body?: string }) => {
		if (options?.body) {
			for (const mix of SyncPushSchema.parse(JSON.parse(options.body)).savedMixes ?? []) {
				const stored = server.mixes.get(mix.mixId);
				if (!stored || mix.updatedAt > stored.updatedAt) server.mixes.set(mix.mixId, mix);
			}
			return Response.json({ books: [], settingsUpdatedAt: null });
		}
		return Response.json({
			books: [],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			...(!server.predatesMixes && { savedMixes: [...server.mixes.values()] }),
			serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
		} satisfies SyncResponse);
	},
}));

const { pullSync, pushSync } = await import("../index");
const { getSettings } = await import("../../db/queries/settings");
const { addSavedMix, getSavedMixes, setSavedMixDeleted } = await import(
	"../../db/queries/saved-mixes"
);
const { recordServerTime } = await import("../server-clock");
recordServerTime({ serverTime: 0, sentAt: 0, receivedAt: 0 });

const NIGHT = {
	id: "0b7a3c1e-2f4d-4a5b-9c6d-7e8f9a0b1c2d",
	name: "Rainy night",
	mix: { master: 0.4, layers: { rain: 0.6, whales: 0.2 } },
};
const TRAIN = {
	id: "1c8b4d2f-3a5e-4b6c-8d7e-8f9a0b1c2d3e",
	name: "Night train",
	mix: { master: 0.7, layers: { train: 0.5 } },
};

let phone: Device;
let tablet: Device;
const sync = async (device: Device) => {
	on.device = device;
	await pullSync();
	await pushSync(new Set());
};
const namesOn = async (device: Device) => {
	on.device = device;
	return (await getSavedMixes()).map((mix) => mix.name);
};

beforeEach(async () => {
	server.mixes.clear();
	server.predatesMixes = false;
	phone = { library: createTestDb(), prefs: new Map() };
	tablet = { library: createTestDb(), prefs: new Map() };
	for (const device of [phone, tablet]) {
		on.device = device;
		await getSettings();
	}
});
afterEach(() => {
	phone.library.close();
	tablet.library.close();
});

describe("saved mixes across devices", () => {
	it("two devices that each saved one offline both end up with both", async () => {
		on.device = phone;
		await addSavedMix(NIGHT, 1_000);
		on.device = tablet;
		await addSavedMix(TRAIN, 2_000);
		await sync(phone);
		await sync(tablet);
		await sync(phone);
		for (const device of [phone, tablet]) {
			on.device = device;
			expect(await getSavedMixes()).toEqual([TRAIN, NIGHT]);
		}
	});

	it("a delete reaches the other device and does not come back from it", async () => {
		on.device = phone;
		await addSavedMix(NIGHT, 1_000);
		await sync(phone);
		await sync(tablet);
		on.device = phone;
		await setSavedMixDeleted(NIGHT.id, true, 2_000);
		await sync(phone);
		// The tablet pushes its live copy before it hears of the delete.
		on.device = tablet;
		await pushSync(new Set());
		await sync(tablet);
		await sync(phone);
		expect(await namesOn(tablet)).toEqual([]);
		expect(await namesOn(phone)).toEqual([]);

		on.device = phone;
		await setSavedMixDeleted(NIGHT.id, false, 3_000);
		await sync(phone);
		await sync(tablet);
		expect(await namesOn(tablet)).toEqual(["Rainy night"]);
	});

	it("signing in keeps and uploads the mixes made signed out, and adds the account's", async () => {
		on.device = tablet;
		await addSavedMix(TRAIN, 2_000);
		await sync(tablet);
		on.device = phone;
		await addSavedMix(NIGHT, 1_000);
		await sync(phone);
		expect(await namesOn(phone)).toEqual(["Night train", "Rainy night"]);
		expect([...server.mixes.keys()].sort()).toEqual([NIGHT.id, TRAIN.id]);
	});

	it("a server from before saved mixes leaves the local ones alone", async () => {
		server.predatesMixes = true;
		on.device = phone;
		await addSavedMix(NIGHT, 1_000);
		await sync(phone);
		expect(await namesOn(phone)).toEqual(["Rainy night"]);
	});
});
