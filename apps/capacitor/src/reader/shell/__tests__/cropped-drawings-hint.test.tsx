import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { click, flush, type Rendered, render } from "../../../test/render";
import type { MarkShape } from "../../pages/marks/mark-model";
import { createMarksStore } from "../../pages/marks/marks-store";
import type { PageDrawing } from "../../pages/marks/page-drawing";
import type { PageRect } from "../../pages/page-content";
import type { PageRenderer } from "../../pages/page-renderer";
import { CroppedDrawingsHint } from "../cropped-drawings-hint";

const mutate = vi.hoisted(() => vi.fn());
vi.mock("@/services/db/hooks", () => ({
	queryHooks: { useSetPageOptions: () => ({ mutate }) },
}));

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	mutate.mockClear();
});

const CROP: PageRect = { x: 0.2, y: 0.2, width: 0.6, height: 0.6 };
const book = {
	id: "b",
	pageOptions: JSON.stringify({ direction: "ltr", coverAlone: true, cropMargins: true }),
} as unknown as Book;

/** A page's crop is known once it is measured, as the cropped pages find it. */
function croppedPages(): PageRenderer {
	const measured = new Set<number>();
	return {
		measure: async (index: number) => {
			measured.add(index);
			return { width: 60, height: 60 };
		},
		cropOf: (index: number) => (measured.has(index) ? CROP : null),
	} as unknown as PageRenderer;
}

const stroke = (pts: number[]): MarkShape => ({
	kind: "pen",
	color: "blue",
	width: "thin",
	geom: { pts },
	text: null,
});
const IN_MARGIN = stroke([500, 5000, 1500, 5000]);
const ON_SHOWN = stroke([4000, 5000, 6000, 5000]);

function drawingWith(marksOf: Record<number, MarkShape>, isHidden = false): PageDrawing {
	const marks = createMarksStore("b", {
		load: () => new Promise(() => {}),
		add: async () => {},
		update: async () => {},
		setDeleted: async () => {},
	});
	for (const [page, shape] of Object.entries(marksOf)) marks.add(Number(page), shape);
	return { marks, rotation: 0, isHidden } as unknown as PageDrawing;
}

async function mount(drawing: PageDrawing, shown: number[], pages = croppedPages()) {
	view = await render(
		<CroppedDrawingsHint book={book} drawing={drawing} pages={pages} shown={shown} />,
	);
	await flush();
	return view;
}

describe("the hint that cropped margins hide drawings (LESE-432.4)", () => {
	it("shows on a page or spread with a drawing in its margin, and on no other", async () => {
		const drawing = drawingWith({ 0: ON_SHOWN, 1: IN_MARGIN });
		expect((await mount(drawing, [0])).text()).toBe("");
		view?.unmount();
		expect((await mount(drawing, [0, 1])).text()).toContain("Cropped margins hide drawings here");
	});

	it("stays away while drawings are hidden or no margin is cropped", async () => {
		expect((await mount(drawingWith({ 0: IN_MARGIN }, true), [0])).text()).toBe("");
		view?.unmount();
		const whole = { measure: async () => ({ width: 1, height: 1 }) } as unknown as PageRenderer;
		expect((await mount(drawingWith({ 0: IN_MARGIN }), [0], whole)).text()).toBe("");
	});

	it("shows the margins again, and goes when it is closed", async () => {
		const shown = await mount(drawingWith({ 0: IN_MARGIN }), [0]);
		await click(shown.getButton("Show margins"));
		expect(mutate).toHaveBeenCalledWith({
			id: "b",
			options: expect.objectContaining({ cropMargins: false }),
		});
		await click(shown.getButton("Close"));
		expect(shown.text()).toBe("");
	});
});
