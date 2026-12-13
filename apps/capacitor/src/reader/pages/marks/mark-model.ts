import { z } from "zod";
import type { PageMarkColor, PageMarkKind, PageMarkWidth } from "@/services/db/schema";

/** A page is this many units wide and high, unturned, whatever its shape. */
export const MARK_UNITS = 10000;
export const MAX_STROKE_POINTS = 2000;
export const MAX_MARKS_PER_PAGE = 1000;

export type DrawTool = Extract<PageMarkKind, "pen" | "highlighter">;
export const DRAW_TOOLS: readonly DrawTool[] = ["pen", "highlighter"];

export const MARK_COLORS: Record<PageMarkColor, string> = {
	yellow: "#eab308",
	green: "#22c55e",
	blue: "#3b82f6",
	pink: "#ec4899",
};
export const MARK_COLOR_KEYS = Object.keys(MARK_COLORS) as PageMarkColor[];
export const MARK_WIDTHS: readonly PageMarkWidth[] = ["thin", "medium", "thick"];

const WIDTH_OF_PAGE: Record<PageMarkWidth, number> = { thin: 0.003, medium: 0.006, thick: 0.012 };
const MARKER_WIDER = 4;

/** A stroke's width in units of the unturned page's width. */
export const strokeWidthOf = (kind: PageMarkKind, width: PageMarkWidth) =>
	WIDTH_OF_PAGE[width] * MARK_UNITS * (kind === "highlighter" ? MARKER_WIDER : 1);

/** A stroke's points, flat: x0, y0, x1, y1, … in units of the unturned page. */
export type StrokeGeom = { pts: number[] };

export type PageMark = {
	id: string;
	bookId: string;
	page: number;
	kind: PageMarkKind;
	color: PageMarkColor;
	width: PageMarkWidth;
	geom: StrokeGeom;
	text: string | null;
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

export const DrawStyleSchema = z.object({
	tool: z.enum(["pen", "highlighter"]),
	color: z.enum(["yellow", "green", "blue", "pink"]),
	width: z.enum(["thin", "medium", "thick"]),
});

/** A stored stroke's points, or null when they are not a stroke this build can draw. */
export function parseStrokeGeom(json: string): StrokeGeom | null {
	try {
		const parsed = StrokeGeomSchema.safeParse(JSON.parse(json));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}
