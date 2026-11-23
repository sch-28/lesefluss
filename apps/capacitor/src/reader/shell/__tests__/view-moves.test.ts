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
	rested: vi.fn(),
});

describe("view moves", () => {
	it("I18: tells listeners and the controller when the layout's own scroll rests, never as a scroll end", () => {
		const sink = controller();
		const moves = viewMoves(sink);
		const listener = vi.fn();
		moves.subscribe(listener);
		moves.sink.rested();
		expect(listener).toHaveBeenCalledTimes(1);
		expect(
			sink.rested,
			"so the reader's aim stops claiming later scroll ends",
		).toHaveBeenCalledTimes(1);
		expect(sink.scrollEnd).not.toHaveBeenCalled();
	});

	it("LESE-245: the user's scroll and page turn count as the user's move, the layout's own rest does not", () => {
		const onUserMove = vi.fn();
		const moves = viewMoves(controller(), onUserMove);
		moves.sink.rested();
		moves.sink.scrollEnd(0);
		expect(onUserMove).not.toHaveBeenCalled();
		moves.sink.scroll();
		moves.sink.turn();
		expect(onUserMove).toHaveBeenCalledTimes(2);
	});
});
