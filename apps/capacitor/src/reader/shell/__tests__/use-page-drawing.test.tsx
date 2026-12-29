import { act } from "react";
import { expect, it, vi } from "vitest";
import type { PageMarkRow } from "@/services/db/schema";
import { makeBook } from "@/test/book-fixture";
import { flush, render } from "@/test/render";
import type { PageDrawing } from "../../pages/marks/page-drawing";
import { usePageDrawing } from "../use-page-drawing";

const db = vi.hoisted(() => ({ add: vi.fn(async (_rows: readonly PageMarkRow[]) => {}) }));
vi.mock("@/services/db/queries/page-marks", async (actual) => ({
	...(await actual<object>()),
	getPageMarksByBook: async () => [],
	addPageMarks: db.add,
}));
vi.mock("@/hooks/use-back-handler", () => ({ useBackHandler: () => {} }));
vi.mock("../use-page-options", () => ({
	usePageOptions: () => ({ options: { rotation: 0, marksHidden: false }, change: () => {} }),
}));

let drawing: PageDrawing;
const book = makeBook({ id: "b", fileFormat: "cbz" });
function Probe() {
	drawing = usePageDrawing(book, null, null, 3);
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
