import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Preferences } from "@capacitor/preferences";
import { log } from "../../utils/log";
import { IS_DESKTOP } from "../../utils/platform";
import { secureClear } from "../connectors/secure-store";
import { getDesktopBridge } from "../desktop";
import { desktopBackend } from "../originals/desktop";
import { forgetMirroredPositions, restoreMirroredPositions } from "../pending-position";
import { loadOwnRevisions } from "../position-revisions";
import { getSecretStore } from "../secure-store";
import { createDrizzleAdapter } from "./adapter";
import { createDriver, type DbDriver, deleteStoreWithoutDriver } from "./driver";
import { type TrackedDriver, trackCalls } from "./driver/track-calls";
import { hasOpfsApi, MUSIC_DIR, removeMusicDirectory } from "./driver/web/opfs-layout";
import type { Ownership } from "./driver/web/ownership";
import { runMigrations } from "./migrations";
import { backfillAddedAt } from "./queries/books";
import { reconcilePendingPositions } from "./reconcile-positions";
import { finishDeletes } from "./unfinished-deletes";

let _driver: DbDriver | null = null;
/** Set only after migrations ran; the Drizzle instance refuses queries until then. */
let _ready: DbDriver | null = null;
let _initPromise: Promise<void> | null = null;
let _ownership: Ownership | null = null;
let _tracked: TrackedDriver | null = null;

export interface InitDbOptions {
	/** "Use it here": take the library from the tab that holds it. */
	claim?: boolean;
	/** The start waits for the library to be let go of (a reload, another tab). */
	onWaiting?: () => void;
}

const movedListeners = new Set<() => void>();

/** Fires when another tab took the library and this one stopped using it. */
export function onDbMoved(listener: () => void): () => void {
	movedListeners.add(listener);
	return () => movedListeners.delete(listener);
}

const SETTLE_QUIET_MS = 150;
const SETTLE_MAX_MS = 3000;

/**
 * Sends the reader's position flushes (a synthetic `pagehide`) and waits for the
 * database to go quiet, for a reload the app starts itself.
 */
export async function flushPendingSaves(): Promise<void> {
	window.dispatchEvent(new Event("pagehide"));
	await _tracked?.settled(SETTLE_QUIET_MS, SETTLE_MAX_MS);
}

/**
 * Another tab claimed the library. The reader's position flushes listen for
 * `pagehide`, so one is sent before the app unmounts (its unmount saves run
 * too); once the statements have settled the database closes and the lock goes.
 */
async function letGo(): Promise<void> {
	await _initPromise?.catch(() => {});
	window.dispatchEvent(new Event("pagehide"));
	for (const listener of movedListeners) listener();
	await _tracked?.settled(SETTLE_QUIET_MS, SETTLE_MAX_MS);
	const driver = _driver;
	_initPromise = null;
	_ready = null;
	_driver = null;
	_tracked = null;
	_ownership = null;
	await driver?.close().catch((err) => log.warn("db", "closing the database failed:", err));
}

/**
 * Open the database and run any pending migrations. Call once at app startup
 * (from DatabaseProvider). Concurrent calls (React Strict Mode double-effect)
 * share one init; a failed init is retried by the next call.
 */
export async function initDb(options: InitDbOptions = {}): Promise<void> {
	if (_initPromise) return _initPromise;

	_initPromise = (async () => {
		// The desktop app holds one window under a single-instance lock: no tab to share with.
		if (!Capacitor.isNativePlatform() && !IS_DESKTOP) {
			const { acquireOwnership } = await import("./driver/web/ownership");
			_ownership = await acquireOwnership({
				claim: options.claim === true,
				onWaiting: options.onWaiting,
				onReleaseRequested: letGo,
			});
		}
		_tracked = trackCalls(await createDriver({ onWaiting: options.onWaiting }));
		const driver = _tracked.driver;
		_driver = driver;
		await driver.open();
		await runMigrations(driver);
		_ready = driver;
		// Idempotent, and only touches rows that are wrong, so it is cheap on every
		// start after the first.
		await backfillAddedAt();
		await finishDeletes();
		// Without them a pulled own row may be taken for another device's, which the
		// reader survives; a start that fails here would leave no app at all.
		await loadOwnRevisions().catch((err) =>
			log.error("db", "could not load own position revisions:", err),
		);
		await restoreMirroredPositions();
		// Entries it cannot write stay for the reader's own recovery and the next start.
		await reconcilePendingPositions().catch((err) =>
			log.error("db", "could not reconcile the pending positions:", err),
		);
	})();

	try {
		return await _initPromise;
	} catch (err) {
		_initPromise = null;
		_ready = null;
		await _driver?.close().catch(() => {});
		_driver = null;
		_tracked = null;
		_ownership?.release();
		_ownership = null;
		throw err;
	}
}

/** The driver the app runs on once migrations ran, else null. */
export function activeDriver(): DbDriver | null {
	return _ready;
}

const adapter = createDrizzleAdapter(() => _ready);

/** Drizzle ORM over the active driver, via the sqlite-proxy adapter. */
export const db = adapter.db;

export const writeTransaction = adapter.writeTransaction;

export const vacuumDb = adapter.vacuum;

// Recovery wipe — each step is independent so a partial failure still leaves the app launchable.
export async function resetAppData(): Promise<void> {
	// Drain any in-flight init so closeConnection doesn't race createConnection/open.
	if (_initPromise) {
		try {
			await _initPromise;
		} catch {
			// init failure is exactly why we're resetting; ignore.
		}
	}

	_initPromise = null;
	_ready = null;
	const driver = _driver;
	_driver = null;
	try {
		if (driver) await driver.deleteDatabase();
		else await deleteStoreWithoutDriver();
	} catch (err) {
		log.warn("db", "deleting the database failed:", err);
	}
	_tracked = null;
	_ownership?.release();
	_ownership = null;

	try {
		await Preferences.clear();
	} catch (err) {
		log.warn("db", "Preferences.clear failed:", err);
	}

	try {
		await getSecretStore().clear();
	} catch (err) {
		log.warn("db", "clearing the secret store failed:", err);
	}

	try {
		await forgetMirroredPositions();
	} catch (err) {
		log.warn("db", "clearing the position mirror failed:", err);
	}
	// Synced connection rows come back after the next sign-in; they must not find the old keys.
	try {
		await secureClear();
	} catch (err) {
		log.warn("db", "clearing the secure store failed:", err);
	}
	// Device-local flags and caches describe the install that is being wiped;
	// left behind, "already suggested e-ink mode" would outlive the reset.
	try {
		localStorage.clear();
	} catch (err) {
		log.warn("db", "localStorage.clear failed:", err);
	}

	if (getDesktopBridge()) {
		try {
			for (const { name } of await desktopBackend.list()) await desktopBackend.remove(name);
		} catch (err) {
			log.warn("db", "removing the stored originals failed:", err);
		}
		// The desktop driver deletes only the database file, not the browser storage beside it.
		try {
			if (hasOpfsApi()) await removeMusicDirectory();
		} catch (err) {
			log.warn("db", "removing the stored music failed:", err);
		}
	}

	if (Capacitor.isNativePlatform()) {
		for (const path of ["books", "originals", "dictionaries", MUSIC_DIR]) {
			try {
				await Filesystem.rmdir({ path, directory: Directory.Data, recursive: true });
			} catch (err) {
				log.warn("db", `remove ${path} dir failed:`, err);
			}
		}
	}
}
