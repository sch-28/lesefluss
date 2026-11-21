// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { NavigationSink } from "../../layouts/layout";
import { viewMoves } from "../view-moves";

const controller = (): NavigationSink => ({
	press: vi.fn(),
	release: vi.fn(),
	wheel: vi.fn(),
	key: vi.fn(),
	scroll: vi.fn(),
	scrollEnd: vi.fn(),
	turn: vi.fn(),
	relayout: vi.fn(),
});

describe("view moves", () => {
	it("tells listeners when the view rests after the layout's own scroll, without the controller hearing it", () => {
		const sink = controller();
		const moves = viewMoves(sink);
		const listener = vi.fn();
		moves.subscribe(listener);
		moves.sink.rested?.();
		expect(listener).toHaveBeenCalledTimes(1);
		expect(sink.scrollEnd).not.toHaveBeenCalled();
	});
});
