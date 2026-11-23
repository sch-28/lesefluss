import { useCallback, useRef, useState } from "react";
import { queryHooks } from "../../services/db/hooks";
import type { GlossaryEntry } from "../../services/db/schema";
import { colorFromLabel } from "./glossary-avatar";
import { generateGlossaryId, normalizeGlossaryLabel } from "./glossary-utils";

type GlossaryPatch = Partial<
	Pick<GlossaryEntry, "label" | "notes" | "color" | "bookId" | "hideMarker">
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
	const draftIds = useRef<Set<string>>(new Set());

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

	const addDraft = useCallback(() => {
		const draft = newEntry(bookId, "");
		draftIds.current.add(draft.id);
		setEntry(draft);
	}, [bookId]);

	const save = useCallback(
		(entryId: string, patch: GlossaryPatch) => {
			const now = Date.now();
			setEntry((prev) => {
				if (!prev || prev.id !== entryId) return prev;
				const next: GlossaryEntry = { ...prev, ...patch, updatedAt: now };
				if (draftIds.current.has(entryId)) {
					if (next.label.trim().length > 0) {
						addEntry.mutate(next);
						draftIds.current.delete(entryId);
					}
				} else {
					updateEntry.mutate({ id: entryId, data: { ...patch, updatedAt: now } });
				}
				return next;
			});
		},
		[addEntry, updateEntry],
	);

	const remove = useCallback(
		(entryId: string) => {
			if (draftIds.current.delete(entryId)) return;
			deleteEntry.mutate({ id: entryId });
		},
		[deleteEntry],
	);

	/** A draft closed without a label is dropped. */
	const close = useCallback(() => {
		setEntry((prev) => {
			if (prev) draftIds.current.delete(prev.id);
			return null;
		});
	}, []);

	return { entry, open: setEntry, findOrCreate, addDraft, save, remove, close };
}

export type GlossaryEditor = ReturnType<typeof useGlossaryEditor>;
