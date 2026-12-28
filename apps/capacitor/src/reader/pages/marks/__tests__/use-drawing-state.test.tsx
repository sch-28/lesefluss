import { DEFAULT_PAGE_OPTIONS } from "@lesefluss/core";
import { act } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { render } from "@/test/render";
import type { NoteEditor } from "../marks-store";
import type { PageDrawing } from "../page-drawing";
import { useDrawingState } from "../use-drawing-state";

const NOTE: NoteEditor = {
	page: 2,
	markId: null,
	geom: { x: 1000, y: 1000, w: 3500 },
	text: "",
	style: { color: "blue", width: "medium" },
};
const NO_IO = {
	load: async () => [],
	add: async () => {},
	update: async () => {},
	setDeleted: async () => {},
};
const OPTIONS = { options: { ...DEFAULT_PAGE_OPTIONS, marksHidden: false }, change: () => {} };

let drawing: PageDrawing;
function Probe() {
	drawing = useDrawingState("b", OPTIONS, undefined, NO_IO);
	return null;
}

beforeEach(() => localStorage.clear());

describe("a note started from the page's menu", () => {
	it("writes with the text tool, and Done gives the kept tool back", async () => {
		await render(<Probe />);
		act(() => drawing.setStyle({ tool: "highlighter" }));
		act(() => drawing.startNote(NOTE));
		expect(drawing.isOn).toBe(true);
		expect(drawing.style.tool).toBe("text");
		expect(drawing.marks.note()).toMatchObject({ page: 2 });
		act(() => drawing.setStyle({ color: "pink" }));
		expect(drawing.style).toMatchObject({ tool: "text", color: "pink" });
		act(() => drawing.done());
		act(() => drawing.start());
		expect(drawing.style).toMatchObject({ tool: "highlighter", color: "pink" });
		const next = await render(<Probe />);
		expect(drawing.style, "kept on this device").toMatchObject({ tool: "highlighter" });
		next.unmount();
	});

	it("keeps a tool picked while the note is open, the text tool too", async () => {
		await render(<Probe />);
		act(() => drawing.startNote(NOTE));
		act(() => drawing.setStyle({ tool: "text" }));
		act(() => drawing.done());
		act(() => drawing.start());
		expect(drawing.style.tool).toBe("text");
	});
});
