import type { PageRotation } from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";
import type { DrawSurface } from "../draw-surface";
import { markAt } from "../mark-hit";
import { type DrawStyle, type DrawTool, MARK_UNITS, type MarkShape } from "../mark-model";
import { arrowPath, ellipseOf, movedShape, rectPath, shownBounds } from "../mark-shapes";
import { beginGesture } from "../mark-tools";
import { createMarksStore } from "../marks-store";
import type { PageDrawing } from "../page-drawing";

const PAGE = { left: 100, top: 50, width: 400, height: 600 };

function surfaceOf(): DrawSurface {
	const { left, top, width, height } = PAGE;
	const rect = { left, top, width, height, right: left + width, bottom: top + height } as DOMRect;
	return { page: 3, rect, element: document.createElement("div") };
}

function drawingWith(tool: DrawTool, rotation: PageRotation = 0) {
	const marks = createMarksStore("b", {
		load: async () => [],
		add: async () => {},
		update: async () => {},
		setDeleted: async () => {},
	});
	const style: DrawStyle = { tool, color: "blue", width: "medium" };
	const drawing = { marks, rotation, style, isHidden: false, reveal: vi.fn() };
	return drawing as unknown as PageDrawing & { style: DrawStyle; isHidden: boolean };
}

/** A press from client `from` to `to`, moving in even steps, as the arbiter hands it over. */
function drag(drawing: PageDrawing, from: [number, number], to: [number, number] = from) {
	const surface = surfaceOf();
	const at = (x: number, y: number) => ({ x: PAGE.left + x, y: PAGE.top + y });
	const gesture = beginGesture(drawing, surface, at(...from));
	for (let i = 1; i <= 8; i++)
		gesture.take(at(from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8));
	gesture.show();
	gesture.end();
	return surface;
}

const pen = (pts: number[]): MarkShape => ({
	kind: "pen",
	color: "pink",
	width: "thin",
	geom: { pts },
	text: null,
});

describe("drawing a shape", () => {
	it.each([
		0, 90, 180, 270,
	] as const)("keeps a rectangle where it was dragged on a page turned %i degrees", (rotation) => {
		const drawing = drawingWith("rect", rotation);
		drag(drawing, [40, 60], [200, 300]);
		const [rect] = drawing.marks.marksOn(3);
		expect(rect.kind).toBe("rect");
		const shown = shownBounds(rect, rotation);
		expect(shown.left).toBeCloseTo(40 / PAGE.width, 3);
		expect(shown.top).toBeCloseTo(60 / PAGE.height, 3);
		expect(shown.right).toBeCloseTo(200 / PAGE.width, 3);
		expect(shown.bottom).toBeCloseTo(300 / PAGE.height, 3);
		expect(drawing.reveal).toHaveBeenCalled();
	});

	it("keeps an arrow's direction, its head where the drag ended", () => {
		const drawing = drawingWith("arrow");
		drag(drawing, [200, 300], [40, 60]);
		expect(drawing.marks.marksOn(3)[0].geom).toEqual({ x1: 5000, y1: 5000, x2: 1000, y2: 1000 });
	});

	it("keeps no shape from a slip shorter than a few px", () => {
		const drawing = drawingWith("ellipse");
		drag(drawing, [40, 60], [43, 62]);
		expect(drawing.marks.marksOn(3)).toEqual([]);
	});

	it("draws an arrow's head at its tip, no longer than half the arrow", () => {
		const geom = { x1: 0, y1: 0, x2: 1000, y2: 0 };
		const path = arrowPath(geom, 0, MARK_UNITS, 1000);
		expect(path.startsWith("M0 0L1000 0M")).toBe(true);
		const wing = path.split("M")[2].split("L")[0].split(" ").map(Number);
		expect(Math.hypot(1000 - wing[0], wing[1])).toBeCloseTo(500, 0);
		expect(rectPath({ x1: 0, y1: 0, x2: 10, y2: 20 }, 0, MARK_UNITS)).toBe("M0 0L10 0L10 20L0 20Z");
		expect(ellipseOf({ x1: 0, y1: 0, x2: 2000, y2: 1000 }, 90, MARK_UNITS)).toEqual({
			cx: 9500,
			cy: 1000,
			rx: 500,
			ry: 1000,
		});
	});
});

describe("the eraser", () => {
	it("rubs out every mark its drag crosses, and one undo brings them back", () => {
		const drawing = drawingWith("eraser");
		drawing.marks.add(3, pen([1000, 0, 1000, 10000]), 1);
		drawing.marks.add(3, pen([3000, 0, 3000, 10000]), 2);
		drawing.marks.add(3, pen([8000, 0, 8000, 10000]), 3);
		drag(drawing, [20, 300], [150, 300]);
		expect(drawing.marks.marksOn(3).map((mark) => mark.geom)).toEqual([
			{ pts: [8000, 0, 8000, 10000] },
		]);
		drawing.marks.undo();
		expect(drawing.marks.marksOn(3)).toHaveLength(3);
	});

	it("hides what it takes while it rubs, and rubs nothing while the marks are hidden", () => {
		const drawing = drawingWith("eraser");
		drawing.marks.add(3, pen([1000, 0, 1000, 10000]), 1);
		const gesture = beginGesture(drawing, surfaceOf(), { x: PAGE.left + 40, y: PAGE.top + 10 });
		gesture.show();
		expect(drawing.marks.live()?.hides.size).toBe(1);
		gesture.cancel();
		expect(drawing.marks.marksOn(3)).toHaveLength(1);
		drawing.isHidden = true;
		drag(drawing, [40, 10]);
		expect(drawing.marks.marksOn(3)).toHaveLength(1);
	});
});

describe("the select tool", () => {
	it("picks a mark by its line, moves it by a drag, and lets go on a tap beside it", () => {
		const drawing = drawingWith("select");
		drawing.marks.add(3, pen([1000, 1000, 1000, 5000]), 1);
		const [mark] = drawing.marks.marksOn(3);
		drag(drawing, [43, 200]);
		expect(drawing.marks.picked()?.id).toBe(mark.id);
		drag(drawing, [40, 200], [80, 260]);
		expect(drawing.marks.marksOn(3)[0]).toMatchObject({
			id: mark.id,
			geom: { pts: [2000, 2000, 2000, 6000] },
		});
		drag(drawing, [300, 500]);
		expect(drawing.marks.picked()).toBeNull();
		drawing.marks.undo();
		expect(drawing.marks.marksOn(3)[0].geom).toEqual(mark.geom);
	});

	it("moves no mark off its page", () => {
		const moved = movedShape(pen([1000, 1000, 2000, 2000]), -5000, 20000);
		expect(moved.geom).toEqual({ pts: [0, 9000, 1000, 10000] });
	});

	it("takes the topmost mark, a note before what is drawn under it", () => {
		const drawing = drawingWith("select");
		drawing.marks.add(3, pen([1000, 1000, 1000, 5000]), 1);
		drawing.marks.add(3, { ...pen([1000, 1000, 1000, 5000]), color: "green" } as MarkShape, 2);
		drawing.marks.add(
			3,
			{ kind: "text", color: "blue", width: "thin", geom: { x: 0, y: 0, w: 3000 }, text: "n" },
			3,
		);
		const [, upper, note] = drawing.marks.marksOn(3);
		const view = { width: 400, height: 600, rotation: 0 as const, noteBox: () => null };
		expect(markAt(drawing.marks.marksOn(3), { x: 40, y: 200 }, view)?.id).toBe(upper.id);
		const noteBox = (id: string) =>
			id === note.id ? { left: 0, top: 150, right: 120, bottom: 250 } : null;
		expect(markAt(drawing.marks.marksOn(3), { x: 40, y: 200 }, { ...view, noteBox })?.id).toBe(
			note.id,
		);
	});
});

describe("the text tool", () => {
	it("opens a note where it was tapped on a turned page, and a press elsewhere keeps it", () => {
		const drawing = drawingWith("text", 90);
		drag(drawing, [100, 300]);
		const editor = drawing.marks.note();
		expect(editor).toMatchObject({ page: 3, markId: null, geom: { x: 5000, y: 7500 } });
		drawing.marks.setDraft("hello");
		drag(drawing, [300, 500]);
		expect(drawing.marks.note()).toBeNull();
		expect(drawing.marks.marksOn(3)).toMatchObject([{ kind: "text", text: "hello" }]);
	});
});
