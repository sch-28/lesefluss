import { act } from "react";
import { expect, it, vi } from "vitest";
import { toast } from "@/components/toast";
import type { PageMarkRow } from "@/services/db/schema";
import { makeBook } from "@/test/book-fixture";
import { flush, render } from "@/test/render";
import { MARKS_SURFACE } from "../../pages/marks/draw-surface";
import { STEP_TOAST } from "../../pages/marks/mark-notices";
import type { PageDrawing } from "../../pages/marks/page-drawing";
import { usePageDrawing } from "../use-page-drawing";

const db = vi.hoisted(() => ({
	add: vi.fn(async (_rows: readonly PageMarkRow[]) => {}),
	setDeleted: vi.fn(async () => {}),
}));
vi.mock("@/services/db/queries/page-marks", async (actual) => ({
	...(await actual<object>()),
	getPageMarksByBook: async () => [],
	addPageMarks: db.add,
	setPageMarksDeleted: db.setDeleted,
}));
vi.mock("@/hooks/use-back-handler", () => ({ useBackHandler: () => {} }));
vi.mock("../use-page-options", () => ({
	usePageOptions: () => ({ options: { rotation: 0, marksHidden: false }, change: () => {} }),
}));

const look = vi.hoisted(() => ({ colours: null as string | null }));
vi.mock("../use-page-look", () => ({ usePageLook: () => look }));

let drawing: PageDrawing;
const book = makeBook({ id: "b", fileFormat: "cbz" });
function Probe({ shown = [0], isScroll = false }: { shown?: number[]; isScroll?: boolean }) {
	drawing = usePageDrawing(book, null, null, { shown, count: 3, isScroll });
	return null;
}
const type = (text: string) =>
	act(() => {
		drawing.startNote({
			page: 1,
			markId: null,
			geom: { x: 1000, y: 1000, w: 3500 },
			text: "",
			style: { color: "blue", width: "medium" },
		});
		drawing.marks.setDraft(text);
	});
const kept = () => db.add.mock.calls.flatMap(([rows]) => rows.map((row) => row.text));

it("a note being typed is stored when the app is hidden and when the reader is left (LESE-439.3 ac-3)", async () => {
	const view = await render(<Probe />);
	await flush();
	type("Before the call");
	act(() => void window.dispatchEvent(new Event("pagehide")));
	await flush();
	expect(kept()).toEqual(["Before the call"]);
	type("Before leaving");
	view.unmount();
	await flush();
	expect(kept()).toEqual(["Before the call", "Before leaving"]);
});

it("black is drawn light only where the pages are shown dark (LESE-439)", async () => {
	const lightAt = async (colours: string | null) => {
		look.colours = colours;
		const view = await render(<Probe />);
		await flush();
		view.unmount();
		return drawing.isBlackDrawnLight;
	};
	expect([await lightAt("dark"), await lightAt(null)]).toEqual([true, false]);
});

it("an undo or redo says which page it changed only when that page is not in view (LESE-439)", async () => {
	const said = vi.spyOn(toast, "info").mockImplementation(() => "");
	const view = await render(<Probe shown={[0, 1]} />);
	await flush();
	act(() => {
		drawing.marks.add(1, {
			kind: "pen",
			color: "blue",
			width: "medium",
			geom: { pts: [100, 100, 900, 900] },
			text: null,
		});
	});
	act(() => drawing.undo());
	act(() => drawing.redo());
	expect(said).not.toHaveBeenCalled();
	await view.rerender(<Probe shown={[2]} />);
	act(() => drawing.undo());
	act(() => drawing.redo());
	expect(said.mock.calls.map(([text]) => text)).toEqual(["Undone on page 2", "Redone on page 2"]);
	act(() => drawing.redo());
	expect(said, "nothing left to redo").toHaveBeenCalledTimes(2);
	view.unmount();
});

it("in Scroll the pages on screen count, not the one drawing began on (LESE-439)", async () => {
	const said = vi.spyOn(toast, "info").mockImplementation(() => "");
	said.mockClear();
	const surface = (page: number, top: number) => {
		const element = document.body.appendChild(document.createElement("div"));
		element.setAttribute(MARKS_SURFACE, String(page));
		element.getBoundingClientRect = () => new DOMRect(0, top, 300, 500);
	};
	surface(0, -450);
	surface(1, -100);
	const view = await render(<Probe shown={[0]} isScroll />);
	await flush();
	const stroke = {
		kind: "pen" as const,
		color: "blue" as const,
		width: "medium" as const,
		geom: { pts: [100, 100, 900, 900] },
		text: null,
	};
	act(() => void drawing.marks.add(0, stroke));
	act(() => void drawing.marks.add(1, stroke));
	act(() => drawing.undo());
	expect(said, "page 2 is on screen").not.toHaveBeenCalled();
	act(() => drawing.undo());
	expect(said.mock.calls.map(([text]) => text)).toEqual(["Undone on page 1"]);
	view.unmount();
});

it("an undo that is not saved no longer says it was undone (LESE-441)", async () => {
	const said = vi.spyOn(toast, "info").mockImplementation(() => "");
	said.mockClear();
	const dismissed = vi.spyOn(toast, "dismiss").mockImplementation(() => "");
	const failed = vi.spyOn(toast, "error").mockImplementation(() => "");
	const view = await render(<Probe shown={[2]} />);
	await flush();
	act(() => {
		drawing.marks.add(1, {
			kind: "pen",
			color: "blue",
			width: "medium",
			geom: { pts: [100, 100, 900, 900] },
			text: null,
		});
	});
	await flush();
	db.setDeleted.mockRejectedValueOnce(new Error("disk full"));
	act(() => drawing.undo());
	expect(said).toHaveBeenCalledExactlyOnceWith("Undone on page 2", { id: STEP_TOAST });
	expect(dismissed).not.toHaveBeenCalled();
	await flush();
	expect(dismissed).toHaveBeenCalledExactlyOnceWith(STEP_TOAST);
	expect(failed.mock.calls[0][0]).toBe("Couldn't undo or redo that.");
	view.unmount();
});
