import { z } from "zod";
import type { PageMarkColor, PageMarkKind, PageMarkWidth } from "@/services/db/schema";

/** A page is this many units wide and high, unturned, whatever its shape. */
export const MARK_UNITS = 10000;
export const MAX_STROKE_POINTS = 2000;
export const MAX_MARKS_PER_PAGE = 1000;
export const MAX_MARKS_PER_BOOK = 20000;
/** What a book's marks may weigh: their points and note text, as stored. */
export const MAX_MARK_BYTES_PER_BOOK = 4_000_000;
export const MAX_NOTE_CHARS = 500;

export type DrawTool = PageMarkKind | "select" | "eraser";
/** The tools in the order the rail and the tool sheet show them, in two groups. */
export const TOOL_GROUPS: readonly (readonly DrawTool[])[] = [
	["select", "pen", "highlighter", "eraser"],
	["rect", "ellipse", "arrow", "text"],
];

export const MARK_COLORS: Record<PageMarkColor, string> = {
	yellow: "#eab308",
	green: "#22c55e",
	blue: "#3b82f6",
	pink: "#ec4899",
};
/** A note's words on its tinted paper: dark in every theme, as the page under it is light. */
export const NOTE_INK = "#1c1917";
export const MARK_COLOR_KEYS = Object.keys(MARK_COLORS) as PageMarkColor[];
export const MARK_WIDTHS: readonly PageMarkWidth[] = ["thin", "medium", "thick"];

const WIDTH_OF_PAGE: Record<PageMarkWidth, number> = { thin: 0.003, medium: 0.006, thick: 0.012 };
const MARKER_WIDER = 4;
/** A note's letters, in parts of the unturned page's width, by the width picked. */
export const NOTE_FONT_OF_PAGE: Record<PageMarkWidth, number> = {
	thin: 0.02,
	medium: 0.028,
	thick: 0.04,
};
/** A new note's box, in units of the unturned page's width. */
export const NOTE_WIDTH = 3500;

/** A stroke's width in units of the unturned page's width. */
export const strokeWidthOf = (kind: PageMarkKind, width: PageMarkWidth) =>
	WIDTH_OF_PAGE[width] * MARK_UNITS * (kind === "highlighter" ? MARKER_WIDER : 1);

/** A stroke's points, flat: x0, y0, x1, y1, … in units of the unturned page. */
export type StrokeGeom = { pts: number[] };
/** A rectangle's or circle's corners, or an arrow from its tail to its head. */
export type BoxGeom = { x1: number; y1: number; x2: number; y2: number };
/** A note's top left corner and its width. */
export type NoteGeom = { x: number; y: number; w: number };
export type MarkGeom = StrokeGeom | BoxGeom | NoteGeom;

export type StrokeKind = Extract<PageMarkKind, "pen" | "highlighter">;
export type BoxKind = Extract<PageMarkKind, "rect" | "ellipse" | "arrow">;

/** How a mark looks, without where it is kept. */
export type MarkShape =
	| { kind: StrokeKind; color: PageMarkColor; width: PageMarkWidth; geom: StrokeGeom; text: null }
	| { kind: BoxKind; color: PageMarkColor; width: PageMarkWidth; geom: BoxGeom; text: null }
	| { kind: "text"; color: PageMarkColor; width: PageMarkWidth; geom: NoteGeom; text: string };

export type PageMark = MarkShape & {
	id: string;
	bookId: string;
	page: number;
	createdAt: number;
	updatedAt: number;
};

export type DrawStyle = { tool: DrawTool; color: PageMarkColor; width: PageMarkWidth };
export const DEFAULT_DRAW_STYLE: DrawStyle = { tool: "pen", color: "yellow", width: "medium" };

const unit = z.number().int().min(0).max(MARK_UNITS);
export const StrokeGeomSchema = z.object({
	pts: z
		.array(unit)
		.min(2)
		.max(MAX_STROKE_POINTS * 2)
		.refine((pts) => pts.length % 2 === 0, "points come in pairs"),
});
const BoxGeomSchema = z.object({ x1: unit, y1: unit, x2: unit, y2: unit });
const NoteGeomSchema = z.object({ x: unit, y: unit, w: unit.min(1) });
const NoteTextSchema = z.string().min(1).max(MAX_NOTE_CHARS);

export const DrawStyleSchema = z.object({
	tool: z.enum(["select", "pen", "highlighter", "eraser", "rect", "ellipse", "arrow", "text"]),
	color: z.enum(["yellow", "green", "blue", "pink"]),
	width: z.enum(["thin", "medium", "thick"]),
});

const GEOM_OF: Record<PageMarkKind, z.ZodType<MarkGeom>> = {
	pen: StrokeGeomSchema,
	highlighter: StrokeGeomSchema,
	rect: BoxGeomSchema,
	ellipse: BoxGeomSchema,
	arrow: BoxGeomSchema,
	text: NoteGeomSchema,
};

const isKey = <K extends string>(record: Record<K, unknown>, key: string): key is K =>
	Object.keys(record).includes(key);

/** A stored mark's look, or null when it is not one this build can draw. */
export function parseMarkShape(row: {
	kind: string;
	color: string;
	width: string;
	geom: string;
	text: string | null;
}): MarkShape | null {
	const schema = isKey(GEOM_OF, row.kind) ? GEOM_OF[row.kind] : null;
	const isKnownLook =
		isKey(MARK_COLORS, row.color) && MARK_WIDTHS.includes(row.width as PageMarkWidth);
	if (!schema || !isKnownLook) return null;
	try {
		const geom = schema.safeParse(JSON.parse(row.geom));
		if (!geom.success) return null;
		if (row.kind === "text" && !NoteTextSchema.safeParse(row.text).success) return null;
		return {
			kind: row.kind,
			color: row.color,
			width: row.width,
			geom: geom.data,
			text: row.kind === "text" ? row.text : null,
		} as MarkShape;
	} catch {
		return null;
	}
}

const utf8 = new TextEncoder();
/** At most this many bytes per note character, as stored in UTF-8. */
export const MAX_NOTE_CHAR_BYTES = 3;

/** What a mark weighs against its book's limit: its geom and its words as stored. */
export const markBytes = (shape: MarkShape) =>
	JSON.stringify(shape.geom).length + (shape.text ? utf8.encode(shape.text).length : 0);
