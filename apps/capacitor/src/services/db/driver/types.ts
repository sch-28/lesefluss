export type DbDriverKind = "native" | "opfs" | "legacy" | "desktop";

export type DbRow = Record<string, unknown>;

/**
 * The SQLite connection the app runs on. `kind` says which storage is active:
 * native (Android), "opfs" (web, SQLite WASM on OPFS), "legacy" (web, the
 * jeep-sqlite store in IndexedDB, kept as the fallback) or "desktop" (a SQLite
 * file in the desktop app's main process).
 */
export interface DbDriver {
	readonly kind: DbDriverKind;
	open(): Promise<void>;
	/** Safe to call when already closed. */
	close(): Promise<void>;
	/** Closes the connection if open, then deletes the stored database. */
	deleteDatabase(): Promise<void>;
	run(sql: string, params?: unknown[]): Promise<void>;
	query(sql: string, params?: unknown[]): Promise<DbRow[]>;
	/** One or more statements without parameters. */
	execute(sql: string): Promise<void>;
	begin(): Promise<void>;
	commit(): Promise<void>;
	rollback(): Promise<void>;
}

/** `Error.name` of the failure where the library is on OPFS but can't be opened right now. */
export const STORAGE_BUSY_ERROR = "StorageBusyError";

/** `Error.name` of the failure where another tab holds the library. */
export const DB_IN_USE_ERROR = "DbInUseError";

/** `Error.name` of the failure where this browser window allows no storage at all. */
export const STORAGE_UNAVAILABLE_ERROR = "StorageUnavailableError";
