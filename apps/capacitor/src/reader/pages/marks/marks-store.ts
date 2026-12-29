import { storableNoteText } from "@lesefluss/core";
import type { PageMarkRow } from "@/services/db/schema";
import { log } from "@/utils/log";
import { randomSessionId } from "@/utils/random-id";
import { after, type Op, renameMarks } from "./mark-history";
import {
	MAX_MARK_BYTES_PER_BOOK,
	MAX_MARKS_PER_BOOK,
	MAX_MARKS_PER_PAGE,
	MAX_NOTE_CHAR_BYTES,
	MAX_NOTE_CHARS,
	type MarkShape,
	markBytes,
	type NoteGeom,
	type PageMark,
	parseMarkShape,
} from "./mark-model";

export type MarksIO = {
	load(bookId: string): Promise<PageMarkRow[]>;
	add(row: PageMarkRow): Promise<void>;
	update(row: PageMarkRow): Promise<void>;
	setDeleted(id: string, deleted: boolean, now: number): Promise<void>;
};

/** What a change came to: kept, or refused because the page or the book is full. */
export type MarkResult = "done" | "page-full" | "book-full";

/** A mark under way, not kept yet, and the kept marks it stands in for meanwhile. */
export type LiveMark = { page: number; shape: MarkShape | null; hides: ReadonlySet<string> };

/** A note being written: a new one where it was placed, or a kept one being changed. */
export type NoteEditor = {
	page: number;
	markId: string | null;
	geom: NoteGeom;
	text: string;
	style: Pick<MarkShape, "color" | "width">;
};

const UNDO_DEPTH = 100;
const NONE: readonly PageMark[] = Object.freeze([]);

function markOf(row: PageMarkRow): PageMark | null {
	const shape = parseMarkShape(row);
	if (!shape) return null;
	const { id, bookId, page, createdAt, updatedAt } = row;
	return { ...shape, id, bookId, page, createdAt, updatedAt };
}

const rowOf = (mark: PageMark): PageMarkRow => ({
	...mark,
	geom: JSON.stringify(mark.geom),
	deleted: false,
});

const byAge = (a: PageMark, b: PageMark) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);

/**
 * A book's marks, kept by page, with this drawing's undo and redo, the mark picked and the note
 * being written. Each change shows at once and is written straight away; one that could not be
 * written is taken back. `onRefused` hears of every change a full page or book turned away.
 */
export function createMarksStore(
	bookId: string,
	io: MarksIO,
	onRefused: (result: Exclude<MarkResult, "done">) => void = () => {},
) {
	const pages = new Map<number, readonly PageMark[]>();
	const byId = new Map<string, PageMark>();
	let bytes = 0;
	let undos: Op[] = [];
	let redos: Op[] = [];
	let live: LiveMark | null = null;
	let picked: string | null = null;
	let note: NoteEditor | null = null;
	let draft = "";
	let version = 0;
	const listeners = new Set<() => void>();
	const liveListeners = new Set<() => void>();
	const changed = () => {
		version++;
		for (const listener of listeners) listener();
	};
	const put = (mark: PageMark) => {
		if (byId.has(mark.id)) return;
		byId.set(mark.id, mark);
		bytes += markBytes(mark);
		pages.set(mark.page, [...(pages.get(mark.page) ?? NONE), mark].sort(byAge));
	};
	const take = (mark: PageMark) => {
		const kept = byId.get(mark.id);
		if (!kept) return;
		byId.delete(mark.id);
		bytes -= markBytes(kept);
		const on = pages.get(kept.page) ?? NONE;
		pages.set(
			kept.page,
			on.filter((other) => other.id !== mark.id),
		);
	};
	const refuse = (result: Exclude<MarkResult, "done">) => {
		onRefused(result);
		return result;
	};
	const drop = (op: Op) => {
		undos = undos.filter((kept) => kept !== op);
		redos = redos.filter((kept) => kept !== op);
	};
	const did = (op: Op) => {
		undos = [...undos, op].slice(-UNDO_DEPTH);
		redos = [];
	};
	const write = (what: string, done: Promise<unknown>, undo: () => void) =>
		done.catch((err) => {
			log.warn("page-marks", `${what} not saved:`, err);
			undo();
			changed();
		});
	const tombstone = (marks: readonly PageMark[], now: number) =>
		Promise.all(marks.map((mark) => io.setDeleted(mark.id, true, now)));
	/** Brings erased marks back under new ids: a synced delete is final, so the old id stays deleted. */
	const revive = (op: Extract<Op, { kind: "add" | "remove" }>, now: number) => {
		renameMarks([...undos, ...redos], new Map(op.marks.map((m) => [m.id, randomSessionId()])), now);
		for (const mark of op.marks) put(mark);
		return Promise.all(op.marks.map((mark) => io.add(rowOf(mark))));
	};

	/** Plays an op forwards (redo) or backwards (undo); the answer takes it back if unsaved. */
	const play = (op: Op, isForward: boolean, now: number) => {
		if (op.kind === "change") {
			const from = isForward ? op.before : op.after;
			const to = { ...(isForward ? op.after : op.before), updatedAt: after(from, now) };
			take(from);
			put(to);
			return {
				done: io.update(rowOf(to)),
				revert: () => {
					take(to);
					put(from);
				},
			};
		}
		const isShown = (op.kind === "add") === isForward;
		if (!isShown) for (const mark of op.marks) take(mark);
		return {
			done: isShown ? revive(op, now) : tombstone(op.marks, now),
			revert: () => {
				for (const mark of op.marks) (isShown ? take : put)(mark);
			},
		};
	};
	const step = (from: () => Op[], isForward: boolean) => {
		const op = from().at(-1);
		if (!op) return;
		if (isForward) {
			redos = redos.slice(0, -1);
			undos = [...undos, op];
		} else {
			undos = undos.slice(0, -1);
			redos = [...redos, op];
		}
		const { done, revert } = play(op, isForward, Date.now());
		changed();
		write(isForward ? "redo" : "undo", done, () => {
			revert();
			drop(op);
		});
	};

	const add = (page: number, shape: MarkShape, now = Date.now()): MarkResult => {
		if ((pages.get(page)?.length ?? 0) >= MAX_MARKS_PER_PAGE) return refuse("page-full");
		if (byId.size >= MAX_MARKS_PER_BOOK || bytes + markBytes(shape) > MAX_MARK_BYTES_PER_BOOK)
			return refuse("book-full");
		const mark = { ...shape, id: randomSessionId(), bookId, page, createdAt: now, updatedAt: now };
		const op: Op = { kind: "add", marks: [mark] };
		put(mark);
		did(op);
		changed();
		write("mark", io.add(rowOf(mark)), () => {
			take(mark);
			drop(op);
		});
		return "done";
	};
	const remove = (marks: readonly PageMark[], now = Date.now()) => {
		const kept = marks.flatMap((mark) => byId.get(mark.id) ?? []);
		if (kept.length === 0) return;
		const op: Op = { kind: "remove", marks: kept };
		for (const mark of kept) take(mark);
		did(op);
		changed();
		write("erase", tombstone(kept, now), () => {
			for (const mark of kept) put(mark);
			drop(op);
		});
	};
	/** The mark `before` given a new look or place; refused when it would make the book too heavy. */
	const change = (before: PageMark, shape: MarkShape, now = Date.now()): MarkResult => {
		const kept = byId.get(before.id);
		if (!kept) return "done";
		if (bytes - markBytes(kept) + markBytes(shape) > MAX_MARK_BYTES_PER_BOOK)
			return refuse("book-full");
		const changedMark = { ...kept, ...shape, updatedAt: after(kept, now) } as PageMark;
		const op: Op = { kind: "change", before: kept, after: changedMark };
		take(kept);
		put(changedMark);
		did(op);
		changed();
		write("change", io.update(rowOf(changedMark)), () => {
			take(changedMark);
			put(kept);
			drop(op);
		});
		return "done";
	};
	const closeNote = (): MarkResult | null => {
		const editor = note;
		if (!editor) return null;
		note = null;
		const text = draft.trim() ? draft : "";
		changed();
		if (!editor.markId) {
			if (!text) return null;
			return add(editor.page, { kind: "text", ...editor.style, geom: editor.geom, text });
		}
		const mark = byId.get(editor.markId);
		if (!mark || mark.text === text) return null;
		if (!text) {
			remove([mark]);
			return "done";
		}
		return change(mark, { ...mark, kind: "text", geom: editor.geom, text });
	};

	const loaded = io.load(bookId).then(
		(rows) => {
			for (const row of rows) {
				const mark = markOf(row);
				if (mark) put(mark);
			}
			changed();
		},
		(err) => log.warn("page-marks", "marks not read:", err),
	);

	return {
		loaded,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		version: () => version,
		marksOn: (page: number): readonly PageMark[] => pages.get(page) ?? NONE,
		drawnPages: (pageCount = Number.POSITIVE_INFINITY) =>
			[...pages.keys()]
				.filter((page) => page < pageCount && pages.get(page)?.length)
				.sort((a, b) => a - b),
		canUndo: () => undos.length > 0,
		canRedo: () => redos.length > 0,
		add,
		remove,
		change,
		undo: () => step(() => undos, false),
		redo: () => step(() => redos, true),
		/** Done: what is on the pages stays, and there is nothing left to undo. */
		forgetHistory() {
			if (undos.length === 0 && redos.length === 0) return;
			undos = [];
			redos = [];
			changed();
		},
		/** The mark picked to move, change or delete, while it is still on its page. */
		picked: (): PageMark | null => (picked ? (byId.get(picked) ?? null) : null),
		pick(mark: PageMark | null) {
			if ((mark?.id ?? null) === picked) return;
			picked = mark?.id ?? null;
			changed();
		},
		note: () => note,
		/** Opens a note, keeping the open one; refused up front when the note written out in full could not be kept. */
		openNote(editor: NoteEditor): MarkResult {
			closeNote();
			const kept = editor.markId ? byId.get(editor.markId) : undefined;
			if (!kept && (pages.get(editor.page)?.length ?? 0) >= MAX_MARKS_PER_PAGE)
				return refuse("page-full");
			const fullNote = JSON.stringify(editor.geom).length + MAX_NOTE_CHARS * MAX_NOTE_CHAR_BYTES;
			const roomTaken = bytes - (kept ? markBytes(kept) : 0);
			if (
				(!kept && byId.size >= MAX_MARKS_PER_BOOK) ||
				roomTaken + fullNote > MAX_MARK_BYTES_PER_BOOK
			)
				return refuse("book-full");
			note = editor;
			draft = editor.text;
			picked = null;
			changed();
			return "done";
		},
		setDraft(text: string) {
			draft = storableNoteText(text.slice(0, MAX_NOTE_CHARS));
		},
		/** Keeps what was written: a new note, a changed one, or none when it was emptied. */
		closeNote,
		live: () => live,
		setLive(next: LiveMark | null) {
			live = next;
			for (const listener of liveListeners) listener();
		},
		subscribeLive(listener: () => void) {
			liveListeners.add(listener);
			return () => {
				liveListeners.delete(listener);
			};
		},
	};
}

export type MarksStore = ReturnType<typeof createMarksStore>;
