import { DEFAULT_PAGE_OPTIONS } from "@lesefluss/core";
import { act } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { flush, render } from "@/test/render";
import { DEFAULT_DRAW_STYLE, type MarkShape } from "../mark-model";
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

describe("the pen a device starts with (LESE-439.2 ac-1)", () => {
	const STYLE_KEY = "lesefluss:draw-style";
	const styleAt = async (stored?: string) => {
		if (stored) localStorage.setItem(STYLE_KEY, stored);
		const view = await render(<Probe />);
		const { style } = drawing;
		view.unmount();
		return style;
	};

	it("is blue where no colour was ever chosen, also after a tool was", async () => {
		expect(await styleAt()).toEqual({ tool: "pen", color: "blue", width: "medium" });
		const view = await render(<Probe />);
		act(() => drawing.setStyle({ tool: "arrow" }));
		view.unmount();
		expect(JSON.parse(localStorage.getItem(STYLE_KEY) ?? "")).toEqual({ tool: "arrow" });
		expect((await styleAt()).color).toBe("blue");
	});

	it("keeps a chosen colour, and falls back whole on what it cannot read", async () => {
		const chosen = { tool: "pen", color: "yellow", width: "thin" };
		expect(await styleAt(JSON.stringify(chosen))).toEqual(chosen);
		for (const broken of ["not json", '"pen"', '{"tool":"laser"}'])
			expect(await styleAt(broken)).toEqual(DEFAULT_DRAW_STYLE);
	});
});

describe("a colour or width chosen with a drawing picked (LESE-439.2 ac-3)", () => {
	const stroke: MarkShape = {
		kind: "pen",
		color: "teal",
		width: "thin",
		geom: { pts: [1, 2, 3, 4] },
		text: null,
	};
	const only = () => drawing.marks.marksOn(0)[0];

	it("changes that drawing, undo restores it, and the pen keeps its own", async () => {
		await render(<Probe />);
		act(() => {
			drawing.start();
			drawing.marks.add(0, stroke);
			drawing.setStyle({ tool: "select" });
		});
		act(() => drawing.marks.pick(only()));
		expect(drawing.style, "shows the picked drawing's").toMatchObject({
			color: "teal",
			width: "thin",
		});
		act(() => drawing.setStyle({ color: "red" }));
		act(() => drawing.setStyle({ width: "thick" }));
		expect(only()).toMatchObject({ color: "red", width: "thick", geom: stroke.geom });
		act(() => drawing.setStyle({ width: "thick" }));
		act(() => drawing.undo());
		expect(only(), "choosing the same again is no step").toMatchObject({
			color: "red",
			width: "thin",
		});
		act(() => drawing.undo());
		expect(only()).toMatchObject({ color: "teal", width: "thin" });
		act(() => drawing.setStyle({ tool: "pen" }));
		expect(drawing.style).toMatchObject({ color: "blue", width: "medium" });
	});

	it("with nothing picked sets the next drawing's", async () => {
		await render(<Probe />);
		act(() => {
			drawing.start();
			drawing.setStyle({ tool: "select" });
		});
		act(() => drawing.setStyle({ color: "black" }));
		expect(drawing.style).toMatchObject({ tool: "select", color: "black" });
	});
});

describe("drawing in a book whose drawings were not read (LESE-439.3 ac-2)", () => {
	it("reads them first and starts only once they are there", async () => {
		let isBroken = true;
		const io = {
			...NO_IO,
			load: async () => {
				if (isBroken) throw new Error("disk");
				return [];
			},
		};
		function Unread() {
			drawing = useDrawingState("b", OPTIONS, undefined, io);
			return null;
		}
		const view = await render(<Unread />);
		await flush();
		await act(async () => drawing.start());
		await flush();
		expect(drawing.isOn).toBe(false);
		isBroken = false;
		await act(async () => drawing.startNote(NOTE));
		await flush();
		expect(drawing.isOn).toBe(true);
		expect(drawing.marks.note()).toMatchObject({ page: 2 });
		view.unmount();
	});
});
