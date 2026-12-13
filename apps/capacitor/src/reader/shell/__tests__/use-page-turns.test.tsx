import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { PageNav } from "../layout-views/pages";
import { usePageTurns } from "../use-page-turns";

function Probe({ view, isDrawing }: { view: PageNav; isDrawing: boolean }) {
	usePageTurns(view, isDrawing, { enabled: false, invert: false }, 10, "ltr", null);
	return null;
}

const press = (key: string) =>
	act(async () => {
		window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
		window.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
	});

let shown: Rendered | undefined;
afterEach(() => {
	shown?.unmount();
	shown = undefined;
});

describe("page turns from the keyboard (LESE-297)", () => {
	it("turns no page while drawing, and turns again after Done", async () => {
		const view = { step: vi.fn(), turnTo: vi.fn() } as unknown as PageNav;
		shown = await render(<Probe view={view} isDrawing />);
		for (const key of ["ArrowRight", "ArrowLeft", "PageDown", " ", "End"]) await press(key);
		expect(view.step).not.toHaveBeenCalled();
		expect(view.turnTo).not.toHaveBeenCalled();
		await shown.rerender(<Probe view={view} isDrawing={false} />);
		await press("ArrowRight");
		expect(view.step).toHaveBeenCalledWith(1);
	});
});
