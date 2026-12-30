import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../../../test/render";
import { type DrawStyle, MAX_NOTE_CHARS, type MarkShape } from "../mark-model";
import { createMarksStore, type MarksStore } from "../marks-store";
import { type PageDrawing, PageDrawingContext } from "../page-drawing";
import { PageMarksLayer } from "../page-marks-layer";

function drawingOf(marks: MarksStore, style: Partial<DrawStyle> = {}): PageDrawing {
	return {
		marks,
		rotation: 0,
		isOn: true,
		isHidden: false,
		style: { tool: "select", color: "blue", width: "medium", ...style },
		canUndo: false,
		canRedo: false,
		start: vi.fn(),
		startNote: vi.fn(),
		done: vi.fn(),
		setStyle: vi.fn(),
		toggleHidden: vi.fn(),
		undo: marks.undo,
		redo: marks.redo,
		reveal: vi.fn(),
	};
}

const store = () =>
	createMarksStore("b", {
		load: () => new Promise(() => {}),
		add: async () => {},
		update: async () => {},
		setDeleted: async () => {},
	});

const note = (text: string): MarkShape => ({
	kind: "text",
	color: "pink",
	width: "thin",
	geom: { x: 1000, y: 2000, w: 3500 },
	text,
});

const layer = (drawing: PageDrawing) => (
	<PageDrawingContext.Provider value={drawing}>
		<PageMarksLayer index={0} size={{ width: 400, height: 600 }} />
	</PageDrawingContext.Provider>
);

describe("a page's notes", () => {
	it("shows markup and long text as plain words inside the note's box", async () => {
		const marks = store();
		const markup = '<img src=x onerror="alert(1)"><b>bold</b>';
		marks.add(0, note(markup), 1);
		marks.add(0, note("x".repeat(MAX_NOTE_CHARS)), 2);
		const { container } = await render(layer(drawingOf(marks)));
		const shown = container.querySelectorAll('[data-testid="page-note"]');
		expect(shown).toHaveLength(2);
		expect(shown[0].textContent).toBe(markup);
		expect(shown[0].querySelector("img, b")).toBeNull();
		expect(shown[1].className).toContain("overflow-hidden");
		const box = shown[1].parentElement as HTMLElement;
		expect(box.className).toContain("flex-col");
		expect(box.style.maxHeight).not.toBe("");
	});

	it("deletes the picked mark from its button, and undo brings it back", async () => {
		const marks = store();
		marks.add(0, note("keep me"), 1);
		marks.pick(marks.marksOn(0)[0]);
		const drawing = drawingOf(marks);
		const rendered = await render(layer(drawing));
		await act(async () => rendered.getButton("Delete note").click());
		expect(marks.marksOn(0)).toEqual([]);
		marks.undo();
		expect(marks.marksOn(0)).toMatchObject([{ text: "keep me" }]);
	});

	it("writes a note in a box that keeps its words when it closes", async () => {
		const marks = store();
		marks.openNote({
			page: 0,
			markId: null,
			geom: { x: 0, y: 0, w: 3500 },
			text: "",
			style: { color: "green", width: "thick" },
		});
		const { container } = await render(layer(drawingOf(marks, { tool: "text" })));
		const editor = container.querySelector("textarea");
		expect(editor?.maxLength).toBe(MAX_NOTE_CHARS);
		await act(async () => {
			marks.setDraft("written");
			editor?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		});
		expect(marks.marksOn(0)).toMatchObject([{ kind: "text", text: "written", color: "green" }]);
	});

	it("shows rectangles, circles and arrows, and nothing while the marks are hidden", async () => {
		const marks = store();
		const box = { x1: 1000, y1: 1000, x2: 4000, y2: 3000 };
		for (const kind of ["rect", "ellipse", "arrow"] as const)
			marks.add(0, { kind, color: "blue", width: "thin", geom: box, text: null }, 1);
		const { container } = await render(layer(drawingOf(marks)));
		expect(container.querySelectorAll("svg path")).toHaveLength(2);
		expect(container.querySelectorAll("svg ellipse")).toHaveLength(1);
		const hidden = await render(layer({ ...drawingOf(marks), isHidden: true }));
		expect(hidden.container.querySelectorAll("path, ellipse")).toHaveLength(0);
	});
});
