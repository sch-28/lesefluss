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

/**
 * The steps left once marks were deleted (`gone`) or changed (`fresh`, by id) elsewhere: none touches
 * a deleted mark or takes a mark back to before the other change; adding or erasing one still can.
 */
export function followElsewhere(
	ops: readonly Op[],
	gone: ReadonlySet<string>,
	fresh: ReadonlyMap<string, PageMark> = new Map(),
): Op[] {
	return ops.filter((op) => {
		if (op.kind === "change") return !gone.has(op.before.id) && !fresh.has(op.before.id);
		op.marks = op.marks.filter((mark) => !gone.has(mark.id)).map((m) => fresh.get(m.id) ?? m);
		return op.marks.length > 0;
	});
}

const UNDO_DEPTH = 100;

/** The steps a drawing can undo and redo, the newest last. */
export function undoStacks() {
	let undos: Op[] = [];
	let redos: Op[] = [];
	return {
		canUndo: () => undos.length > 0,
		canRedo: () => redos.length > 0,
		did(op: Op) {
			undos = [...undos, op].slice(-UNDO_DEPTH);
			redos = [];
		},
		drop(op: Op) {
			undos = undos.filter((kept) => kept !== op);
			redos = redos.filter((kept) => kept !== op);
		},
		has: (op: Op) => undos.includes(op) || redos.includes(op),
		/** Moves the newest step over to the other side and answers it. */
		step(isForward: boolean): Op | undefined {
			const op = (isForward ? redos : undos).at(-1);
			if (!op) return undefined;
			if (isForward) [undos, redos] = [[...undos, op], redos.slice(0, -1)];
			else [undos, redos] = [undos.slice(0, -1), [...redos, op]];
			return op;
		},
		rename: (ids: ReadonlyMap<string, string>, now: number) =>
			renameMarks([...undos, ...redos], ids, now),
		followElsewhere(gone: ReadonlySet<string>, fresh?: ReadonlyMap<string, PageMark>) {
			undos = followElsewhere(undos, gone, fresh);
			redos = followElsewhere(redos, gone, fresh);
		},
		clear() {
			undos = [];
			redos = [];
		},
	};
}
