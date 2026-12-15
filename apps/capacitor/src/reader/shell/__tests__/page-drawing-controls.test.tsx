import { describe, expect, it, vi } from "vitest";
import { render } from "../../../test/render";
import type { PageDrawing } from "../../pages/marks/page-drawing";
import { DrawHeaderActions } from "../draw-header-actions";
import { DrawRail } from "../page-drawing-controls";

const drawing = (isHidden = false) =>
	({
		isOn: true,
		isHidden,
		style: { tool: "pen", color: "yellow", width: "medium" },
		canUndo: false,
		canRedo: false,
		setStyle: vi.fn(),
		toggleHidden: vi.fn(),
		undo: vi.fn(),
		redo: vi.fn(),
		done: vi.fn(),
	}) as unknown as PageDrawing;

describe("the drawing controls (LESE-413.10)", () => {
	it("the Marker shows a brush, not the text Highlight's highlighter, and says what it draws", async () => {
		const view = await render(<DrawRail drawing={drawing()} hasText />);
		const marker = view.getButton("Marker");
		expect(marker.querySelector("svg")?.getAttribute("class")).toContain("lucide-brush");
		expect(marker.querySelector(".lucide-highlighter")).toBeNull();
		expect(marker.title).toMatch(/see-through strokes.*To highlight text, select it/);
	});

	it("on pages without text (a comic, a scanned PDF) the Marker's hint says nothing of selecting text", async () => {
		const view = await render(<DrawRail drawing={drawing()} hasText={false} />);
		const marker = view.getButton("Marker");
		expect(marker.title).toBe("Marker draws see-through strokes.");
	});

	it("Hide and Show say they apply on all the reader's devices", async () => {
		const shown = await render(<DrawHeaderActions drawing={drawing()} />);
		expect(shown.queryButton("Hide drawings on all your devices")).not.toBeNull();
		const hidden = await render(<DrawHeaderActions drawing={drawing(true)} />);
		expect(hidden.queryButton("Show drawings on all your devices")).not.toBeNull();
	});
});
