import { storableNoteText } from "@lesefluss/core";
import type { PageMarkRow } from "@/services/db/schema";
import { randomSessionId } from "@/utils/random-id";
import { after, type Op, renameMarks, undoStacks } from "./mark-history";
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
} from "./mark-model";
import { type MarkNotices, type MarkResult, type Refusal, SILENT } from "./mark-notices";
import { nounOf } from "./mark-words";
import { type Failure, markWrites } from "./mark-writes";
import { MarkGone, type MarksIO, markOf, rowOf } from "./marks-io";
import { marksOnPages } from "./marks-on-pages";
import { storedMarks } from "./stored-marks";

/** A mark under way, not kept yet, and the kept marks it stands in for meanwhile. */
export type LiveMark = { page: number; shape: MarkShape | null; hides: ReadonlySet<string> };

/** A dismissed toast still takes a tap for a moment: a second one does nothing. */
const once = <T>(run: () => T) => {
	let isDone = false;
	return () => {
		if (isDone) return undefined;
		isDone = true;
		return run();
	};
};

/** A note being written: a new one where it was placed, or a kept one being changed. */
export type NoteEditor = {
	page: number;
	markId: string | null;
	geom: NoteGeom;
	text: string;
	style: Pick<MarkShape, "color" | "width">;
};

/**
 * A book's marks, kept by page, with this drawing's undo and redo, the mark picked and the note
 * being written. Each change shows at once and is written straight away; one that could not be
 * written is taken back and `notices` says so. Marks changed elsewhere come in once no stroke,
 * note or write is under way.
 */
export function createMarksStore(
	bookId: string,
	io: MarksIO,
	notices: Partial<MarkNotices> = SILENT,
) {
	const tell: MarkNotices = { ...SILENT, ...notices };
	const shown = marksOnPages();
	const history = undoStacks();
	let live: LiveMark | null = null;
	let picked: string | null = null;
	let note: NoteEditor | null = null;
	let draft = "";
	let version = 0;
	let isLeft = false;
	const listeners = new Set<() => void>();
	const liveListeners = new Set<() => void>();
	const changed = () => {
		version++;
		for (const listener of listeners) listener();
	};
	const refuse = (result: Refusal) => {
		tell.refused(result);
		return result;
	};
	const showFirst = (rows: readonly PageMarkRow[]) => {
		for (const row of rows) {
			const mark = shown.get(row.id) ? null : markOf(row);
			if (mark) shown.put(mark);
		}
		tell.unreadOver();
		changed();
	};
	const showAgain = (rows: readonly PageMarkRow[]) => {
		const stored = new Map(rows.flatMap((row) => markOf(row) ?? []).map((mark) => [mark.id, mark]));
		const gone = shown.all().filter((mark) => !stored.has(mark.id));
		const fresh = [...stored.values()].filter(
			(mark) => shown.get(mark.id)?.updatedAt !== mark.updatedAt,
		);
		if (gone.length === 0 && fresh.length === 0) return;
		for (const mark of gone) shown.take(mark.id);
		for (const mark of fresh) shown.put(mark);
		history.followElsewhere(
			new Set(gone.map((mark) => mark.id)),
			new Map(fresh.map((mark) => [mark.id, mark])),
		);
		changed();
	};
	const stored = storedMarks(bookId, io, {
		isBusy: () => !!live || !!note || isRunning(),
		edits: () => started(),
		first: showFirst,
		again: showAgain,
		failed: () => tell.unread(() => void stored.load()),
	});

	/** A change of a mark that is no longer kept: it leaves the page, and can be added back as a new one. */
	const lost = (mark: PageMark) => {
		const latest = shown.get(mark.id) ?? mark;
		shown.take(mark.id);
		history.followElsewhere(new Set([mark.id]));
		tell.gone(
			nounOf(latest),
			once(() => add(latest.page, latest)),
		);
	};
	const { write, started, isRunning } = markWrites({
		kept() {
			if (isLeft) io.tell?.();
		},
		failed() {
			changed();
			// Some of it may have been written: what is stored decides.
			stored.outdate();
		},
		ended: () => stored.settleSoon(),
		unsaved: tell.unsaved,
	});
	const update = (from: PageMark, to: PageMark, op: Op, failure: Failure) => {
		const row = rowOf(to);
		// Taken off the page while it waited: the mark's own write failed, or it was erased since.
		const run = async () => {
			if (shown.get(to.id)) await io.update(row);
		};
		const takeBack = () => {
			history.drop(op);
			if (shown.get(to.id)) shown.put(from);
		};
		return write(
			() =>
				run().catch((err) => {
					if (err instanceof MarkGone) lost(to);
					throw err;
				}),
			takeBack,
			failure,
		);
	};
	const tombstone = (marks: readonly PageMark[], now: number) => () =>
		io.setDeleted(
			marks.map((mark) => mark.id),
			true,
			now,
		);
	/** Brings erased marks back under new ids: a synced delete is final, so the old id stays deleted. */
	const revive = (op: Extract<Op, { kind: "add" | "remove" }>, now: number) => {
		const ids = new Map(op.marks.map((mark) => [mark.id, randomSessionId()]));
		history.rename(ids, now);
		// A page brought back is no step of the history.
		if (!history.has(op)) renameMarks([op], ids, now);
		for (const mark of op.marks) shown.put(mark);
		const rows = op.marks.map(rowOf);
		return () => io.add(rows);
	};

	const step = (isForward: boolean): number | null => {
		const op = history.step(isForward);
		if (!op) return null;
		const now = Date.now();
		const failure: Failure = { what: "step", again: null };
		if (op.kind === "change") {
			const from = isForward ? op.before : op.after;
			const to = { ...(isForward ? op.after : op.before), updatedAt: after(from, now) };
			shown.put(to);
			changed();
			void update(from, to, op, failure);
			return to.page;
		}
		const isShown = (op.kind === "add") === isForward;
		if (!isShown) for (const mark of op.marks) shown.take(mark.id);
		const run = isShown ? revive(op, now) : tombstone(op.marks, now);
		const moved = op.marks;
		changed();
		const takeBack = () => {
			for (const mark of moved) isShown ? shown.take(mark.id) : shown.put(mark);
			history.drop(op);
			if (isShown) history.followElsewhere(new Set(moved.map((mark) => mark.id)));
		};
		void write(run, takeBack, failure);
		return moved[0].page;
	};

	/** Why these new marks do not fit on the page any more, or null. */
	const noRoomFor = (page: number, shapes: readonly MarkShape[]): Refusal | null => {
		if (shown.on(page).length + shapes.length > MAX_MARKS_PER_PAGE) return "page-full";
		const bytes = shapes.reduce((sum, shape) => sum + markBytes(shape), shown.bytes());
		const isFull =
			shown.count() + shapes.length > MAX_MARKS_PER_BOOK || bytes > MAX_MARK_BYTES_PER_BOOK;
		return isFull ? "book-full" : null;
	};
	const add = (page: number, shape: MarkShape, now = Date.now()): MarkResult => {
		const noRoom = noRoomFor(page, [shape]);
		if (noRoom) return refuse(noRoom);
		const mark = { ...shape, id: randomSessionId(), bookId, page, createdAt: now, updatedAt: now };
		let latest: PageMark = mark;
		shown.put(mark);
		history.did({ kind: "add", marks: [mark] });
		changed();
		const row = rowOf(mark);
		const takeBack = () => {
			latest = shown.get(mark.id) ?? mark;
			shown.take(mark.id);
			history.followElsewhere(new Set([mark.id]));
		};
		const again = () => void add(page, latest);
		void write(() => io.add([row]), takeBack, { what: nounOf(mark), again });
		return "done";
	};
	const erase = (
		marks: readonly PageMark[],
		now: number,
		again: (() => void) | null,
		takeBack = () => {},
		what: Failure["what"] = "deletion",
	) => {
		for (const mark of marks) shown.take(mark.id);
		const putBack = () => {
			for (const mark of marks) shown.put(mark);
			takeBack();
		};
		return write(tombstone(marks, now), putBack, { what, again });
	};
	const remove = (marks: readonly PageMark[], now = Date.now()) => {
		const kept = marks.flatMap((mark) => shown.get(mark.id) ?? []);
		if (kept.length === 0) return;
		const op: Op = { kind: "remove", marks: kept };
		history.did(op);
		void erase(
			kept,
			now,
			() => remove(kept),
			() => history.drop(op),
		);
		changed();
	};
	const restore = (marks: readonly PageMark[]) => {
		const noRoom = noRoomFor(marks[0].page, marks);
		if (noRoom) return refuse(noRoom);
		const op: Op = { kind: "add", marks };
		const run = revive(op, Date.now());
		changed();
		const takeBack = () => {
			for (const mark of op.marks) shown.take(mark.id);
		};
		const again = () => void restore(marks);
		void write(run, takeBack, { what: "page-undo", again });
	};
	/**
	 * Deletes all of a page's marks, outside undo and redo: `undo` in the answer brings them back,
	 * whenever it is called; earlier steps that touched them are gone.
	 */
	const clearPage = (page: number, now = Date.now()) => {
		closeNote();
		const marks = shown.on(page);
		if (marks.length === 0) return null;
		history.followElsewhere(new Set(marks.map((mark) => mark.id)));
		const isDeleted = erase(marks, now, null, undefined, "page-deletion");
		changed();
		const undo = once(() => isDeleted.then((is) => void (is && restore(marks))));
		return { marks, isDeleted, undo };
	};
	/** The mark `before` given a new look or place; refused when it would make the book too heavy. */
	const change = (before: PageMark, shape: MarkShape, now = Date.now()): MarkResult => {
		const kept = shown.get(before.id);
		if (!kept) return "done";
		if (shown.bytes() - markBytes(kept) + markBytes(shape) > MAX_MARK_BYTES_PER_BOOK)
			return refuse("book-full");
		const to = { ...kept, ...shape, updatedAt: after(kept, now) } as PageMark;
		const op: Op = { kind: "change", before: kept, after: to };
		shown.put(to);
		history.did(op);
		changed();
		void update(kept, to, op, { what: nounOf(to), again: () => void change(before, shape) });
		return "done";
	};
	const closeNote = (): MarkResult | null => {
		const editor = note;
		if (!editor) return null;
		note = null;
		stored.settleSoon();
		const text = draft.trim() ? draft : "";
		changed();
		if (!editor.markId) {
			if (!text) return null;
			return add(editor.page, { kind: "text", ...editor.style, geom: editor.geom, text });
		}
		const mark = shown.get(editor.markId);
		if (!mark || mark.text === text) return null;
		if (!text) {
			remove([mark]);
			return "done";
		}
		return change(mark, { ...mark, kind: "text", geom: editor.geom, text });
	};

	const loaded = stored.load();
	const setLive = (next: LiveMark | null) => {
		live = next;
		for (const listener of liveListeners) listener();
		if (!next) stored.settleSoon();
	};

	return {
		loaded,
		/** Reads the marks once more after they could not be read; answers whether they are there. */
		load: stored.load,
		hasFailedToLoad: stored.hasFailed,
		/** The book is open: marks written elsewhere come in until the answer is called, which keeps an open note. */
		attach() {
			isLeft = false;
			const unwatch = io.watch?.(stored.outdate);
			return () => {
				isLeft = true;
				closeNote();
				setLive(null);
				unwatch?.();
				tell.unreadOver();
			};
		},
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		version: () => version,
		marksOn: shown.on,
		drawnPages: (pageCount = Number.POSITIVE_INFINITY) => shown.drawn(pageCount),
		canUndo: history.canUndo,
		canRedo: history.canRedo,
		add,
		remove,
		clearPage,
		change,
		undo: () => step(false),
		redo: () => step(true),
		/** Done: what is on the pages stays, and there is nothing left to undo. */
		forgetHistory() {
			if (!history.canUndo() && !history.canRedo()) return;
			history.clear();
			changed();
		},
		/** The mark picked to move, change or delete, while it is still on its page. */
		picked: (): PageMark | null => (picked ? (shown.get(picked) ?? null) : null),
		pick(mark: PageMark | null) {
			if ((mark?.id ?? null) === picked) return;
			picked = mark?.id ?? null;
			changed();
		},
		note: () => note,
		/** Opens a note, keeping the open one; refused up front when the note written out in full could not be kept. */
		openNote(editor: NoteEditor): MarkResult {
			closeNote();
			const kept = editor.markId ? shown.get(editor.markId) : undefined;
			if (!kept && shown.on(editor.page).length >= MAX_MARKS_PER_PAGE) return refuse("page-full");
			const fullNote = JSON.stringify(editor.geom).length + MAX_NOTE_CHARS * MAX_NOTE_CHAR_BYTES;
			const roomTaken = shown.bytes() - (kept ? markBytes(kept) : 0);
			if (
				(!kept && shown.count() >= MAX_MARKS_PER_BOOK) ||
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
		setLive,
		subscribeLive(listener: () => void) {
			liveListeners.add(listener);
			return () => {
				liveListeners.delete(listener);
			};
		},
	};
}

export type MarksStore = ReturnType<typeof createMarksStore>;
