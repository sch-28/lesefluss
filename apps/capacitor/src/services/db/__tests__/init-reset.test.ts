import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbDriver } from "../driver";

const state = vi.hoisted(() => ({
	drivers: [] as DbDriver[],
	migrate: async (_driver: DbDriver) => {},
	deleteWithoutDriver: vi.fn(async () => {}),
	letGo: null as (() => Promise<void>) | null,
	released: 0,
	claims: [] as boolean[],
	loadOwnRevisions: vi.fn(async () => {}),
	restoreMirroredPositions: vi.fn(async () => {}),
	forgetMirroredPositions: vi.fn(async () => {}),
	calls: [] as string[],
	reconcilePendingPositions: vi.fn(async () => {}),
	clearSecrets: vi.fn(async () => {}),
	desktop: null as null | object,
	storedOriginals: [] as string[],
	removedOriginals: [] as string[],
	isNative: false,
	rmdir: vi.fn(async (_options: { path: string }) => {}),
	removeMusic: vi.fn(async () => {}),
}));

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => state.isNative, getPlatform: () => "web" },
}));
vi.mock("@capacitor/filesystem", () => ({
	Directory: {},
	Filesystem: { rmdir: state.rmdir },
}));
vi.mock("../driver/web/opfs-layout", () => ({
	MUSIC_DIR: "music",
	hasOpfsApi: () => true,
	removeMusicDirectory: state.removeMusic,
}));
vi.mock("@capacitor/preferences", () => ({ Preferences: { clear: async () => {} } }));
vi.mock("../../secure-store", () => ({ getSecretStore: () => ({ clear: state.clearSecrets }) }));
vi.mock("../../desktop", () => ({
	HAS_DESKTOP_BRIDGE: false,
	getDesktopBridge: () => state.desktop,
}));
vi.mock("../../originals/desktop", () => ({
	desktopBackend: {
		list: async () => state.storedOriginals.map((name) => ({ name, modifiedAt: 0 })),
		remove: async (name: string) => void state.removedOriginals.push(name),
	},
}));
vi.mock("../driver", () => ({
	createDriver: async () => {
		const driver = state.drivers.shift();
		if (!driver) throw new Error("no driver left");
		return driver;
	},
	deleteStoreWithoutDriver: state.deleteWithoutDriver,
}));
vi.mock("../driver/web/ownership", () => ({
	acquireOwnership: async (options: {
		claim: boolean;
		onReleaseRequested: () => Promise<void>;
	}) => {
		state.claims.push(options.claim);
		state.letGo = options.onReleaseRequested;
		return {
			release: () => {
				state.released++;
			},
		};
	},
}));
const secureClear = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../connectors/secure-store", () => ({ secureClear }));
vi.mock("../migrations", () => ({ runMigrations: (d: DbDriver) => state.migrate(d) }));
vi.mock("../../position-revisions", () => ({ loadOwnRevisions: state.loadOwnRevisions }));
vi.mock("../../pending-position", () => ({
	restoreMirroredPositions: state.restoreMirroredPositions,
	forgetMirroredPositions: state.forgetMirroredPositions,
}));
vi.mock("../reconcile-positions", () => ({
	reconcilePendingPositions: state.reconcilePendingPositions,
}));
vi.mock("../queries/books", () => ({
	backfillAddedAt: async () => {},
}));

const { db, initDb, onDbMoved, resetAppData } = await import("../index");

function fakeDriver(): DbDriver & { closed: boolean; deleted: boolean } {
	const driver = {
		kind: "opfs" as const,
		closed: false,
		deleted: false,
		open: async () => {},
		close: async () => {
			driver.closed = true;
		},
		deleteDatabase: async () => {
			driver.deleted = true;
		},
		execute: async () => {},
		run: async () => {},
		query: async () => [],
		begin: async () => {},
		commit: async () => {},
		rollback: async () => {},
	};
	return driver;
}

describe("initDb and resetAppData", () => {
	beforeEach(async () => {
		state.drivers = [];
		state.migrate = async () => {};
		state.deleteWithoutDriver.mockClear();
		state.letGo = null;
		state.claims = [];
		// Leaves the module with no driver between tests.
		await resetAppData();
		state.deleteWithoutDriver.mockClear();
		state.released = 0;
	});

	it("closes the driver of a failed start and opens a fresh one on retry", async () => {
		const first = fakeDriver();
		const second = fakeDriver();
		state.drivers = [first, second];
		let starts = 0;
		state.migrate = async () => {
			if (starts++ === 0) throw new Error("migration failed");
		};

		await expect(initDb()).rejects.toThrow("migration failed");
		expect(first.closed).toBe(true);

		await initDb();
		expect(second.closed).toBe(false);
	});

	it("takes in the stored own position revisions before the app reads", async () => {
		state.loadOwnRevisions.mockClear();
		state.drivers = [fakeDriver()];
		await initDb();
		expect(state.loadOwnRevisions).toHaveBeenCalledTimes(1);
	});

	it("takes in the positions the native mirror kept, even when the own revisions cannot be read", async () => {
		state.restoreMirroredPositions.mockClear();
		state.loadOwnRevisions.mockRejectedValueOnce(new Error("no such table"));
		state.drivers = [fakeDriver()];
		await initDb();
		expect(state.restoreMirroredPositions).toHaveBeenCalledTimes(1);
	});

	it("L19: reconciles the pending positions after the mirror is restored, and starts when that fails", async () => {
		state.calls = [];
		state.restoreMirroredPositions.mockImplementationOnce(async () => {
			state.calls.push("restore");
		});
		state.reconcilePendingPositions.mockImplementationOnce(async () => {
			state.calls.push("reconcile");
			throw new Error("wedged");
		});
		state.drivers = [fakeDriver()];
		await expect(initDb()).resolves.toBeUndefined();
		expect(state.calls).toEqual(["restore", "reconcile"]);
	});

	it("L19e: the start resolves only once the start reconcile has finished", async () => {
		let finishReconcile = () => {};
		state.reconcilePendingPositions.mockImplementationOnce(
			() => new Promise<void>((resolve) => (finishReconcile = resolve)),
		);
		state.drivers = [fakeDriver()];
		let started = false;
		const starting = initDb().then(() => {
			started = true;
		});
		await vi.waitFor(() => expect(state.reconcilePendingPositions).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(started).toBe(false);
		finishReconcile();
		await starting;
		expect(started).toBe(true);
	});

	it("refuses queries until the migrations have run", async () => {
		let finishMigrations = () => {};
		state.drivers = [fakeDriver()];
		state.migrate = () => new Promise<void>((resolve) => (finishMigrations = resolve));

		const starting = initDb();
		await vi.waitFor(() => expect(state.drivers).toHaveLength(0));
		const early = await db.all(sql`SELECT 1`).catch((err: Error) => err);

		finishMigrations();
		await starting;
		expect((early as { cause?: unknown }).cause).toMatchObject({
			message: expect.stringContaining("not initialised"),
		});
		await expect(db.all(sql`SELECT 1`)).resolves.toEqual([]);
	});

	it("L19f: a reset clears the native position mirror and the pending entries", async () => {
		state.forgetMirroredPositions.mockClear();
		localStorage.setItem("lesefluss:pending-position:b1", "{}");
		state.drivers = [fakeDriver()];
		await initDb();

		await resetAppData();

		expect(state.forgetMirroredPositions).toHaveBeenCalledTimes(1);
		expect(localStorage.length).toBe(0);
		expect(secureClear).toHaveBeenCalled();
	});

	it("a reset removes every secret: the sign-in, pending sign-outs, connector passwords", async () => {
		state.clearSecrets.mockClear();
		await resetAppData();
		expect(state.clearSecrets).toHaveBeenCalledTimes(1);
	});

	it("a secret store that fails to clear does not stop the reset", async () => {
		state.clearSecrets.mockRejectedValueOnce(new Error("no keyring"));
		state.forgetMirroredPositions.mockClear();
		await resetAppData();
		expect(state.forgetMirroredPositions).toHaveBeenCalledTimes(1);
	});

	it("removes the desktop's stored originals, which live outside the database", async () => {
		state.storedOriginals = ["a.cbz", "b.epub"];
		state.removedOriginals = [];
		await resetAppData();
		expect(state.removedOriginals).toEqual([]);

		state.desktop = {};
		try {
			await resetAppData();
		} finally {
			state.desktop = null;
		}
		expect(state.removedOriginals).toEqual(["a.cbz", "b.epub"]);
	});

	it("removes the desktop's downloaded music, which its driver does not reach", async () => {
		state.removeMusic.mockClear();
		await resetAppData();
		expect(state.removeMusic).not.toHaveBeenCalled();

		state.desktop = {};
		try {
			await resetAppData();
		} finally {
			state.desktop = null;
		}
		expect(state.removeMusic).toHaveBeenCalledTimes(1);
	});

	it("removes the downloaded music on Android", async () => {
		state.isNative = true;
		try {
			await resetAppData();
		} finally {
			state.isNative = false;
		}
		expect(state.rmdir.mock.calls.map(([{ path }]) => path)).toContain("music");
	});

	it("resets through the open driver when there is one", async () => {
		const driver = fakeDriver();
		state.drivers = [driver];
		await initDb();

		await resetAppData();

		expect(driver.deleted).toBe(true);
		expect(state.deleteWithoutDriver).not.toHaveBeenCalled();
	});

	it("still deletes the stored database after a start that never got a driver", async () => {
		await expect(initDb()).rejects.toThrow("no driver left");

		await resetAppData();

		expect(state.deleteWithoutDriver).toHaveBeenCalledTimes(1);
	});

	it("lets go of a failed start's tab lock so another tab or a retry can take it", async () => {
		state.drivers = [fakeDriver()];
		state.migrate = async () => {
			throw new Error("migration failed");
		};
		await expect(initDb()).rejects.toThrow("migration failed");
		expect(state.released).toBe(1);
	});

	it("passes a claim on to the tab lock", async () => {
		state.drivers = [fakeDriver()];
		await initDb({ claim: true });
		expect(state.claims).toEqual([true]);
	});

	it("on a claim from another tab: flushes, tells the app, waits for its saves, then closes", async () => {
		const driver = fakeDriver();
		state.drivers = [driver];
		await initDb();

		const steps: string[] = [];
		const onPageHide = () => steps.push("pagehide");
		window.addEventListener("pagehide", onPageHide);
		const unsubscribe = onDbMoved(() => {
			steps.push("moved");
			// The unmounting app's last save, queued after the move was announced.
			void db.run(sql`UPDATE books SET word_position = 1`).then(() => steps.push("saved"));
		});
		const letGo = state.letGo;
		if (!letGo) throw new Error("no ownership taken");
		await letGo();
		window.removeEventListener("pagehide", onPageHide);
		unsubscribe();

		expect(steps).toEqual(["pagehide", "moved", "saved"]);
		expect(driver.closed).toBe(true);
		await expect(db.all(sql`SELECT 1`)).rejects.toBeDefined();
	});
});
