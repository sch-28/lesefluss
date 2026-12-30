import { useCallback, useSyncExternalStore } from "react";

/** An old connection's file the user asked to remove, which stayed: her key refused it, or the removal failed. */
export type KeptOldFile = {
	bookId: string;
	connectionId: string;
	key: string;
	reason: "refused" | "failed";
};

const KEY = "lesefluss:old-files-kept";
const MAX_ENTRIES = 200;
const listeners = new Set<() => void>();

function isKept(value: unknown): value is KeptOldFile {
	const v = value as KeptOldFile | null;
	return (
		!!v &&
		typeof v.bookId === "string" &&
		typeof v.connectionId === "string" &&
		typeof v.key === "string" &&
		(v.reason === "refused" || v.reason === "failed")
	);
}

function read(): KeptOldFile[] {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
		return Array.isArray(parsed) ? parsed.filter(isKept) : [];
	} catch {
		return [];
	}
}

function save(entries: KeptOldFile[]): void {
	try {
		if (entries.length === 0) localStorage.removeItem(KEY);
		else localStorage.setItem(KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
	} catch {
		// Without storage the notice is lost; the file itself still stays.
	}
	for (const listener of listeners) listener();
}

export function keepOldFileNotice(entry: KeptOldFile): void {
	save([...read().filter((e) => e.bookId !== entry.bookId), entry]);
}

export function dismissOldFileNotice(bookId: string): void {
	save(read().filter((e) => e.bookId !== bookId));
}

export function keptOldFileOf(bookId: string): KeptOldFile | null {
	return read().find((e) => e.bookId === bookId) ?? null;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useKeptOldFile(bookId: string): KeptOldFile | null {
	// A string snapshot: useSyncExternalStore needs one that only changes with the notice.
	const snapshot = useSyncExternalStore(
		subscribe,
		useCallback(() => {
			const entry = keptOldFileOf(bookId);
			return entry ? JSON.stringify(entry) : null;
		}, [bookId]),
	);
	return snapshot ? (JSON.parse(snapshot) as KeptOldFile) : null;
}
