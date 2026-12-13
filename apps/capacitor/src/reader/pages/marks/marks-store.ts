import type { PageMarkRow } from "@/services/db/schema";
import { log } from "@/utils/log";
import { randomSessionId } from "@/utils/random-id";
import {
	type DrawStyle,
	MAX_MARKS_PER_PAGE,
	type PageMark,
	parseStrokeGeom,
	type StrokeGeom,
} from "./mark-model";

export type MarksIO = {
	load(bookId: string): Promise<PageMarkRow[]>;
	add(row: PageMarkRow): Promise<void>;
	setDeleted(id: string, deleted: boolean): Promise<void>;
};

/** The stroke under way, in the unturned page's units. */
export type LiveStroke = { page: number; style: DrawStyle; pts: readonly number[] };

const UNDO_DEPTH = 100;
const NONE: readonly PageMark[] = Object.freeze([]);

function markOf(row: PageMarkRow): PageMark | null {
	const geom = parseStrokeGeom(row.geom);
	if (!geom) return null;
	const { deleted: _, geom: __, ...rest } = row;
	return { ...rest, geom };
}

const rowOf = (mark: PageMark): PageMarkRow => ({
	...mark,
	geom: JSON.stringify(mark.geom),
	deleted: false,
});

const byAge = (a: PageMark, b: PageMark) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);

/**
 * A book's marks, kept by page, with this drawing's undo and redo. Each change shows at once and
 * is written straight away; a failed add takes the stroke back off the page.
 */
export function createMarksStore(bookId: string, io: MarksIO) {
	const pages = new Map<number, readonly PageMark[]>();
	let undos: PageMark[] = [];
	let redos: PageMark[] = [];
	let live: LiveStroke | null = null;
	let version = 0;
	const listeners = new Set<() => void>();
	const liveListeners = new Set<() => void>();
	const changed = () => {
		version++;
		for (const listener of listeners) listener();
	};
	const put = (mark: PageMark) => {
		const on = pages.get(mark.page) ?? NONE;
		if (on.some((kept) => kept.id === mark.id)) return;
		pages.set(mark.page, [...on, mark].sort(byAge));
	};
	const take = (mark: PageMark) => {
		const on = pages.get(mark.page);
		if (on)
			pages.set(
				mark.page,
				on.filter((kept) => kept.id !== mark.id),
			);
	};
	const write = (what: string, done: Promise<void>, undo?: () => void) =>
		done.catch((err) => {
			log.warn("page-marks", `${what} not saved:`, err);
			if (!undo) return;
			undo();
			changed();
		});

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
		canUndo: () => undos.length > 0,
		canRedo: () => redos.length > 0,
		/** False when the page holds as many marks as it can. */
		add(page: number, style: DrawStyle, geom: StrokeGeom, now = Date.now()): boolean {
			if ((pages.get(page)?.length ?? 0) >= MAX_MARKS_PER_PAGE) return false;
			const mark: PageMark = {
				id: randomSessionId(),
				bookId,
				page,
				kind: style.tool,
				color: style.color,
				width: style.width,
				geom,
				text: null,
				createdAt: now,
				updatedAt: now,
			};
			put(mark);
			undos = [...undos, mark].slice(-UNDO_DEPTH);
			redos = [];
			changed();
			write("mark", io.add(rowOf(mark)), () => {
				take(mark);
				undos = undos.filter((kept) => kept !== mark);
				redos = redos.filter((kept) => kept !== mark);
			});
			return true;
		},
		undo() {
			const mark = undos.at(-1);
			if (!mark) return;
			undos = undos.slice(0, -1);
			redos = [...redos, mark];
			take(mark);
			changed();
			write("undo", io.setDeleted(mark.id, true), () => {
				put(mark);
				redos = redos.filter((kept) => kept !== mark);
			});
		},
		redo() {
			const mark = redos.at(-1);
			if (!mark) return;
			redos = redos.slice(0, -1);
			undos = [...undos, mark];
			put(mark);
			changed();
			write("redo", io.setDeleted(mark.id, false), () => {
				take(mark);
				undos = undos.filter((kept) => kept !== mark);
			});
		},
		/** Done: what is on the pages stays, and there is nothing left to undo. */
		forgetHistory() {
			if (undos.length === 0 && redos.length === 0) return;
			undos = [];
			redos = [];
			changed();
		},
		live: () => live,
		setLive(next: LiveStroke | null) {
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
