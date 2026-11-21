import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import {
	parseReaderFlags,
	type ReaderFlagBook,
	type ReaderFlags,
	type ReaderKind,
	remoteReaderFor,
} from "@lesefluss/core";
import { useSyncExternalStore } from "react";
import { isNewReaderOn } from "./reader-labs";
import { SYNC_URL } from "./sync/auth-client";

// The remote reader flag (LESE-92.11) and the per-book reader choice are
// device-local, like the labs flag: they work without an account, and offline
// the last good flag holds until the next fetch.
const FLAGS_KEY = "lesefluss:reader-flags";
const choiceKey = (bookId: string) => `lesefluss:reader-choice:${bookId}`;

const listeners = new Set<() => void>();
const notify = () => {
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

function read(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function write(key: string, value: string | null): void {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		// best-effort: without storage nothing is kept past this launch
	}
	notify();
}

let flags: ReaderFlags | null = (() => {
	try {
		return parseReaderFlags(JSON.parse(read(FLAGS_KEY) ?? "null"));
	} catch {
		return null;
	}
})();

/** The last good flag, or null when none was ever fetched. */
export const lastReaderFlags = (): ReaderFlags | null => flags;

/** Fetches the flag; anything but a valid answer keeps the last good one. */
export async function refreshReaderFlags(): Promise<void> {
	if (!SYNC_URL) return;
	try {
		const res = await fetch(`${SYNC_URL}/api/reader-flags`);
		if (!res.ok) return;
		const next = parseReaderFlags(await res.json());
		if (!next) return;
		flags = next;
		write(FLAGS_KEY, JSON.stringify(next));
	} catch {
		// any failure keeps the last good flag
	}
}

/** At start and on every resume, while the new reader is on at all; returns the stop. */
export function watchReaderFlags(): () => void {
	const refresh = () => {
		if (isNewReaderOn()) void refreshReaderFlags();
	};
	const onVisible = () => {
		if (document.visibilityState === "visible") refresh();
	};
	refresh();
	document.addEventListener("visibilitychange", onVisible);
	const handle = Capacitor.isNativePlatform() ? App.addListener("resume", refresh) : null;
	return () => {
		document.removeEventListener("visibilitychange", onVisible);
		void handle?.then((h) => h.remove());
	};
}

export function readerChoice(bookId: string): ReaderKind | null {
	const stored = read(choiceKey(bookId));
	return stored === "new" || stored === "legacy" ? stored : null;
}

export function setReaderChoice(bookId: string, choice: ReaderKind | null): void {
	write(choiceKey(bookId), choice);
}

/**
 * Which reader opens a book: with the labs reader off always the legacy one;
 * else the book's own choice, then the remote flag, then the build default.
 * `book` is null while it loads; the answer is null only when it needs the book.
 */
export function readerFor(
	bookId: string,
	book: ReaderFlagBook | null,
	isLabsOn = isNewReaderOn(),
): ReaderKind | null {
	if (!isLabsOn) return "legacy";
	const choice = readerChoice(bookId);
	if (choice) return choice;
	if (!flags) return "new";
	if (!book && needsBook(flags)) return null;
	return remoteReaderFor(flags, book ?? { contentHash: null, originKey: null, formatVersion: 0 });
}

export function needsBook(current: ReaderFlags | null = flags): boolean {
	if (!current) return false;
	const { contentHashes, originKeyPrefixes, formatVersionBelow } = current.legacy;
	return (
		contentHashes.length > 0 || originKeyPrefixes.length > 0 || formatVersionBelow !== undefined
	);
}

export const needsFormatVersion = (current: ReaderFlags | null = flags) =>
	current?.legacy.formatVersionBelow !== undefined;

/** The markup's format version without parsing it all; 0 for a book without markup. */
export function formatVersionOf(markup: string | null | undefined): number {
	const version = markup?.match(/"formatVersion"\s*:\s*(\d+)/)?.[1];
	return version ? Number(version) : 0;
}

/** Re-renders on a new flag or a changed choice. */
export function useReaderFlagsVersion(): ReaderFlags | null {
	return useSyncExternalStore(subscribe, lastReaderFlags);
}

export function useReaderChoice(bookId: string): ReaderKind | null {
	return useSyncExternalStore(subscribe, () => readerChoice(bookId));
}

const shown = new Map<string, ReaderKind>();

/** The route notes which reader shows a book, so its menu can offer the other one. */
export function noteShownReader(bookId: string, kind: ReaderKind | null): void {
	if (kind) shown.set(bookId, kind);
	else shown.delete(bookId);
}

export const shownReaderOf = (bookId: string): ReaderKind | null => shown.get(bookId) ?? null;

/**
 * The reader the book menu offers to switch to: the one not showing the book,
 * or, outside the reader, the one it would not open in. Outside the reader the
 * markup's format is not loaded, so a format rule counts the book as current.
 */
export function otherReaderFor(book: {
	id: string;
	contentHash: string | null;
	originKey: string | null;
}): ReaderKind {
	const current =
		shownReaderOf(book.id) ??
		readerFor(book.id, { ...book, formatVersion: Number.MAX_SAFE_INTEGER }, true);
	return current === "legacy" ? "new" : "legacy";
}
