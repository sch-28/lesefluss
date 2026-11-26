import { useSyncExternalStore } from "react";

export type ReaderView = "text" | "pages";

/** A page the user turned to that is not linked to the text; `word` is the saved word it was read beside. */
export type PageAnchor = { page: number; word: number };

type Entry = { view: ReaderView; anchor?: PageAnchor; noteDismissed?: true };

// Per book on this device, like the reader choice; never synced.
const viewKey = (bookId: string) => `lesefluss:reader-view:${bookId}`;

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

const isIndex = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0;

function entryOf(bookId: string): Entry | null {
	try {
		const raw = JSON.parse(localStorage.getItem(viewKey(bookId)) ?? "null") as Partial<Entry>;
		if (raw?.view !== "text" && raw?.view !== "pages") return null;
		const { anchor } = raw;
		return {
			view: raw.view,
			...(anchor && isIndex(anchor.page) && isIndex(anchor.word) ? { anchor } : {}),
			...(raw.noteDismissed === true ? { noteDismissed: true } : {}),
		};
	} catch {
		return null;
	}
}

function update(bookId: string, change: (entry: Entry) => Entry): void {
	const next = change(entryOf(bookId) ?? { view: "text" });
	try {
		localStorage.setItem(viewKey(bookId), JSON.stringify(next));
	} catch {
		// best-effort: without storage the choice lasts until the reader closes
	}
	for (const listener of listeners) listener();
}

export const readerViewOf = (bookId: string): ReaderView => entryOf(bookId)?.view ?? "text";

export function setReaderView(bookId: string, view: ReaderView): void {
	if (readerViewOf(bookId) !== view) update(bookId, (entry) => ({ ...entry, view }));
}

export const pageAnchorOf = (bookId: string): PageAnchor | null => entryOf(bookId)?.anchor ?? null;

export function setPageAnchor(bookId: string, anchor: PageAnchor | null): void {
	const was = pageAnchorOf(bookId);
	if (was?.page === anchor?.page && was?.word === anchor?.word) return;
	update(bookId, ({ anchor: _, ...entry }) => (anchor ? { ...entry, anchor } : entry));
}

export const isUnlinkedNoteDismissed = (bookId: string): boolean =>
	entryOf(bookId)?.noteDismissed === true;

export function dismissUnlinkedNote(bookId: string): void {
	update(bookId, (entry) => ({ ...entry, noteDismissed: true }));
}

export function useReaderView(bookId: string): ReaderView {
	return useSyncExternalStore(subscribe, () => readerViewOf(bookId));
}

export function useUnlinkedNoteDismissed(bookId: string): boolean {
	return useSyncExternalStore(subscribe, () => isUnlinkedNoteDismissed(bookId));
}
