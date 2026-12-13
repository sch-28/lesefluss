import type { PageMark } from "./mark-model";

/** One step of a drawing's undo and redo. */
export type Op =
	| { kind: "add" | "remove"; marks: readonly PageMark[] }
	| { kind: "change"; before: PageMark; after: PageMark };

/** A change outdates the mark it changes even when this device's clock is behind the one that drew it. */
export const after = (mark: PageMark, now: number) => Math.max(now, mark.updatedAt + 1);

const renamed = (mark: PageMark, ids: ReadonlyMap<string, string>, now: number) => {
	const id = ids.get(mark.id);
	return id ? { ...mark, id, updatedAt: now } : mark;
};

/** Points every step at the marks' new ids, in place, so later undos and redos follow them. */
export function renameMarks(ops: readonly Op[], ids: ReadonlyMap<string, string>, now: number) {
	for (const op of ops) {
		if (op.kind === "change") {
			op.before = renamed(op.before, ids, now);
			op.after = renamed(op.after, ids, now);
		} else op.marks = op.marks.map((mark) => renamed(mark, ids, now));
	}
}
