import { describe, expect, it, vi } from "vitest";
import type { NavigationSink } from "../../layouts/layout";
import type { PageLayout } from "../../layouts/page-layout";
import { viewportMoves } from "../layout-views/viewport-moves";

const sink = { key: vi.fn() } as unknown as NavigationSink;

describe("the text view's moves (LESE-280)", () => {
	it("in the scroll layout, a selection drag at the edge scrolls the viewport by the asked amount", () => {
		const viewport = document.createElement("div");
		viewport.scrollBy = vi.fn() as typeof viewport.scrollBy;
		const moves = viewportMoves(null, viewport, sink);
		moves.edgeScroll?.(-12);
		expect(viewport.scrollBy).toHaveBeenCalledWith(0, -12);
	});

	it("in page view there is no edge scroll and a step turns the page", () => {
		const page = { turn: vi.fn() } as unknown as PageLayout;
		const moves = viewportMoves(page, document.createElement("div"), sink);
		expect(moves.edgeScroll).toBeUndefined();
		moves.step(1);
		expect(page.turn).toHaveBeenCalledWith(1);
	});
});
