import { z } from "zod";
import { utf8ByteLength } from "./utf8";

/** A page is this many units wide and high, unturned, whatever its shape. */
export const PAGE_MARK_UNITS = 10000;
export const PAGE_MARK_MAX_STROKE_POINTS = 2000;
export const PAGE_MARKS_MAX_PER_PAGE = 1000;
export const PAGE_MARKS_MAX_PER_BOOK = 20000;
/** What a book's live marks may weigh, by `pageMarkBytes`. */
export const PAGE_MARKS_MAX_BYTES_PER_BOOK = 4_000_000;
export const PAGE_MARK_MAX_NOTE_CHARS = 500;

/** Rows in one push and in one pulled page. */
export const PAGE_MARKS_BATCH_MAX = 1000;
/** What the marks of one push or one pulled page may weigh, by `pageMarkBytes`; one mark always fits. */
export const PAGE_MARKS_BATCH_MAX_BYTES = 2_000_000;

export const PAGE_MARK_KINDS = ["pen", "highlighter", "rect", "ellipse", "arrow", "text"] as const;
/** The colours this release offers. Sync and storage take any name, so a later release's colour survives. */
export const PAGE_MARK_COLORS = ["black", "red", "blue", "green", "yellow", "pink"] as const;
export type PageMarkColor = (typeof PAGE_MARK_COLORS)[number];
export const PAGE_MARK_WIDTHS = ["thin", "medium", "thick"] as const;

// Postgres text holds no NUL, and a lone surrogate does not survive UTF-8.
const UNSTORABLE = /\0|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** The last millisecond of year 9999: Postgres `timestamp` takes no later date. */
const LATEST_TIME = 253_402_300_799_999;

/** Note text as it can be stored and synced: what cannot be stored becomes U+FFFD. */
export function storableNoteText(text: string): string {
	return text.replace(new RegExp(UNSTORABLE.source, "g"), "\ufffd");
}

const unit = z.number().int().min(0).max(PAGE_MARK_UNITS);
const StrokeGeomSchema = z.object({
	pts: z
		.array(unit)
		.min(2)
		.max(PAGE_MARK_MAX_STROKE_POINTS * 2)
		.refine((pts) => pts.length % 2 === 0, "points come in pairs"),
});
const BoxGeomSchema = z.object({ x1: unit, y1: unit, x2: unit, y2: unit });
const NoteGeomSchema = z.object({ x: unit, y: unit, w: unit.min(1) });

const markFields = {
	markId: z.string().regex(/^[0-9a-f]{8,64}$/),
	bookId: z.string().regex(/^[0-9a-f]{8}$/),
	page: z.number().int().nonnegative().max(2_147_483_647),
	color: z.string().regex(/^[a-z0-9-]{1,32}$/),
	width: z.enum(PAGE_MARK_WIDTHS),
	deleted: z.boolean(),
	createdAt: z.number().int().nonnegative().max(LATEST_TIME),
	updatedAt: z.number().int().nonnegative().max(LATEST_TIME),
};

/**
 * A mark drawn on a page of a page book, in sync and in a backup. A delete is
 * final: a pushed tombstone stops every device that still holds the mark from
 * bringing it back. The server keeps tombstones as `pageMarkTombstone`.
 */
export const SyncPageMarkSchema = z.discriminatedUnion("kind", [
	z.object({
		...markFields,
		kind: z.enum(["pen", "highlighter"]),
		geom: StrokeGeomSchema,
		text: z.null(),
	}),
	z.object({
		...markFields,
		kind: z.enum(["rect", "ellipse", "arrow"]),
		geom: BoxGeomSchema,
		text: z.null(),
	}),
	z.object({
		...markFields,
		kind: z.literal("text"),
		geom: NoteGeomSchema,
		text: z
			.string()
			.min(1)
			.max(PAGE_MARK_MAX_NOTE_CHARS)
			.refine((text) => !UNSTORABLE.test(text), "unstorable characters"),
	}),
]);

export type SyncPageMark = z.infer<typeof SyncPageMarkSchema>;

/**
 * A tombstone as the server keeps it: only what a delete needs, in the
 * smallest shape the schema still takes.
 */
export function pageMarkTombstone(mark: SyncPageMark): SyncPageMark {
	switch (mark.kind) {
		case "text":
			return { ...mark, deleted: true, geom: { x: 0, y: 0, w: 1 }, text: "-" };
		case "pen":
		case "highlighter":
			return { ...mark, deleted: true, geom: { pts: [0, 0] } };
		default:
			return { ...mark, deleted: true, geom: { x1: 0, y1: 0, x2: 0, y2: 0 } };
	}
}

/** What a mark weighs against its book's limit: its geom and its words as stored. */
export function pageMarkBytes(mark: { geom: unknown; text: string | null }): number {
	return JSON.stringify(mark.geom).length + (mark.text ? utf8ByteLength(mark.text) : 0);
}

/** The marks that parse; the rest are dropped, so one bad row costs that row only. */
export function validPageMarks(rows: readonly unknown[]): {
	marks: SyncPageMark[];
	rejected: number;
} {
	const marks: SyncPageMark[] = [];
	for (const row of rows) {
		const parsed = SyncPageMarkSchema.safeParse(row);
		if (parsed.success) marks.push(parsed.data);
	}
	return { marks, rejected: rows.length - marks.length };
}

/** POST /api/sync/page-marks. Rows are checked one by one: a malformed one is dropped, not the push. */
export const SyncPageMarksPushSchema = z.object({
	marks: z.array(z.unknown()).max(PAGE_MARKS_BATCH_MAX),
});

export type SyncPageMarksPushAnswer = {
	/** Marks of books the server does not hold yet: the client sends them again once it does. */
	held: string[];
	/** Malformed rows, and marks past a page's or a book's limit; neither is stored. */
	dropped: number;
};

/**
 * GET /api/sync/page-marks?since=&after=. `since` is the `asOf` of the last
 * pull that went through to its last page (absent: every mark); `after` is
 * the `next` of the page before. Tombstones included.
 */
export type SyncPageMarksPage = {
	marks: SyncPageMark[];
	/** Server time this page was read at; the first page's is the next pull's `since`. */
	asOf: number;
	/** Absent on the last page. */
	next?: string;
};

const CURSOR_PATTERN = /^(\d{1,16}):([0-9a-f]{8,64})$/;

export function formatPageMarkCursor(changedAt: number, markId: string): string {
	return `${changedAt}:${markId}`;
}

export function parsePageMarkCursor(
	cursor: string | null | undefined,
): { changedAt: number; markId: string } | null {
	const match = cursor ? CURSOR_PATTERN.exec(cursor) : null;
	if (!match) return null;
	const changedAt = Number(match[1]);
	return isPageMarkTime(changedAt) ? { changedAt, markId: match[2] as string } : null;
}

/** A millisecond time Postgres can store. */
export function isPageMarkTime(ms: number): boolean {
	return Number.isSafeInteger(ms) && ms >= 0 && ms <= LATEST_TIME;
}
