import type { PageMarkRow } from "@/services/db/schema";
import { type PageMark, parseMarkShape } from "./mark-model";

export type MarksIO = {
	load(bookId: string): Promise<PageMarkRow[]>;
	/** Keeps all of them or none. */
	add(rows: readonly PageMarkRow[]): Promise<void>;
	/** Rejects with `MarkGone` when the mark is no longer kept. */
	update(row: PageMarkRow): Promise<void>;
	/** Changes all of them or none. */
	setDeleted(ids: readonly string[], deleted: boolean, now: number): Promise<void>;
	/** Calls back when marks were written elsewhere; returns the unsubscribe. */
	watch?(listener: () => void): () => void;
	/** Says marks were written here, for a store that opened meanwhile. */
	tell?(): void;
};

/** The mark a change was meant for was deleted, here or on another device. */
export class MarkGone extends Error {}

export function markOf(row: PageMarkRow): PageMark | null {
	const shape = parseMarkShape(row);
	if (!shape) return null;
	const { id, bookId, page, createdAt, updatedAt } = row;
	return { ...shape, id, bookId, page, createdAt, updatedAt };
}

export const rowOf = (mark: PageMark): PageMarkRow => ({
	...mark,
	geom: JSON.stringify(mark.geom),
	deleted: false,
});
