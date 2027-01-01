import { useCallback, useEffect, useRef, useState } from "react";
import { queryHooks } from "../../services/db/hooks";
import type { GlossaryEntry } from "../../services/db/schema";
import { colorFromLabel } from "./glossary-avatar";
import { generateGlossaryId, normalizeGlossaryLabel } from "./glossary-utils";

type GlossaryPatch = Partial<
	Pick<GlossaryEntry, "label" | "notes" | "color" | "bookId" | "hideMarker" | "image">
>;

const newEntry = (bookId: string, label: string): GlossaryEntry => {
	const now = Date.now();
	return {
		id: generateGlossaryId(),
		bookId,
		label,
		notes: null,
		color: colorFromLabel(label),
		hideMarker: false,
		image: null,
		createdAt: now,
		updatedAt: now,
	};
};

/** The glossary entry being edited and the rules for creating, saving and deleting one; both readers use it. */
export function useGlossaryEditor(bookId: string, entries: readonly GlossaryEntry[]) {
	const addEntry = queryHooks.useAddGlossaryEntry();
	const updateEntry = queryHooks.useUpdateGlossaryEntry();
	const deleteEntry = queryHooks.useDeleteGlossaryEntry();
	const [entry, setEntry] = useState<GlossaryEntry | null>(null);
	// An entry added from the sheet starts with no label and lives only here: sync
	// rejects an empty label, so the first non-empty label commit adds the row.
	const drafts = useRef<Map<string, GlossaryEntry>>(new Map());

	/** Opens the entry whose label matches case-insensitively, or adds one; punctuation around the snippet is dropped. */
	const findOrCreate = useCallback(
		(snippet: string) => {
			const label = normalizeGlossaryLabel(snippet);
			if (!label) return;
			const existing = entries.find((e) => e.label.toLowerCase() === label.toLowerCase());
			if (existing) {
				setEntry(existing);
				return;
			}
			const created = newEntry(bookId, label);
			addEntry.mutate(created, { onSuccess: () => setEntry(created) });
		},
		[bookId, addEntry, entries],
	);

	// A second tap can come before the new row is read back.
	const added = useRef(new Set<string>());
	useEffect(() => {
		for (const { label } of entries) added.current.delete(label.toLowerCase());
	}, [entries]);
	/** Adds a suggested name as it is, without opening it. */
	const addNamed = useCallback(
		(name: string) => {
			const label = normalizeGlossaryLabel(name);
			const key = label.toLowerCase();
			if (!label || added.current.has(key)) return;
			if (entries.some((e) => e.label.toLowerCase() === key)) return;
			added.current.add(key);
			addEntry.mutateAsync(newEntry(bookId, label)).catch(() => added.current.delete(key));
		},
		[bookId, addEntry, entries],
	);

	const addDraft = useCallback(() => {
		const draft = newEntry(bookId, "");
		drafts.current.set(draft.id, draft);
		setEntry(draft);
	}, [bookId]);

	// The sheet commits its fields when it closes, after `entry` is already null, so a save never depends on it.
	const save = useCallback(
		(entryId: string, patch: GlossaryPatch) => {
			const now = Date.now();
			const draft = drafts.current.get(entryId);
			if (draft) {
				const next: GlossaryEntry = { ...draft, ...patch, updatedAt: now };
				if (next.label.trim().length > 0) {
					drafts.current.delete(entryId);
					addEntry.mutate(next);
				} else {
					drafts.current.set(entryId, next);
				}
			} else {
				updateEntry.mutate({ id: entryId, data: { ...patch, updatedAt: now } });
			}
			setEntry((prev) =>
				prev && prev.id === entryId ? { ...prev, ...patch, updatedAt: now } : prev,
			);
		},
		[addEntry, updateEntry],
	);

	const remove = useCallback(
		(entryId: string) => {
			if (drafts.current.delete(entryId)) return;
			deleteEntry.mutate({ id: entryId });
		},
		[deleteEntry],
	);

	/** A draft closed without a label is never written. */
	const close = useCallback(() => setEntry(null), []);

	return { entry, open: setEntry, findOrCreate, addNamed, addDraft, save, remove, close };
}

export type GlossaryEditor = ReturnType<typeof useGlossaryEditor>;
