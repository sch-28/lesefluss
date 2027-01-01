import { useSyncExternalStore } from "react";

// A dismissed suggestion is this device's: names are counted here, and nothing of them syncs.
const keyOf = (bookId: string) => `lesefluss:dismissed-names:${bookId}`;

const NONE: readonly string[] = [];
const listeners = new Set<() => void>();
const held = new Map<string, { raw: string | null; names: readonly string[] }>();

function parse(raw: string | null): readonly string[] {
	if (!raw) return NONE;
	try {
		const stored: unknown = JSON.parse(raw);
		return Array.isArray(stored) ? stored.filter((name) => typeof name === "string") : NONE;
	} catch {
		return NONE;
	}
}

function read(bookId: string): readonly string[] {
	const last = held.get(bookId);
	try {
		const raw = localStorage.getItem(keyOf(bookId));
		if (last && last.raw === raw) return last.names;
		const names = parse(raw);
		held.set(bookId, { raw, names });
		return names;
	} catch {
		return last?.names ?? NONE;
	}
}

function write(bookId: string, names: readonly string[]) {
	const raw = names.length > 0 ? JSON.stringify(names) : null;
	try {
		if (raw) localStorage.setItem(keyOf(bookId), raw);
		else localStorage.removeItem(keyOf(bookId));
	} catch {
		// Without storage the name comes back the next time the book opens.
		held.set(bookId, { raw, names });
	}
	for (const listener of listeners) listener();
}

export function dismissName(bookId: string, name: string) {
	write(bookId, [...new Set([...read(bookId), name.toLowerCase()])]);
}

export function restoreName(bookId: string, name: string) {
	write(
		bookId,
		read(bookId).filter((dismissed) => dismissed !== name.toLowerCase()),
	);
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export const useDismissedNames = (bookId: string) =>
	useSyncExternalStore(subscribe, () => read(bookId));
