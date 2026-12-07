// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { NavigationSink } from "../../layouts/layout";
import type { PageLayout } from "../../layouts/page-layout";
import type { PositionView } from "../../position/controller";
import { quietMoves } from "../layout-views/quiet-moves";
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

describe("moves the sink never hears (LESE-274)", () => {
	it("N9c: a selection's edge turn is a quiet turn that the selection still follows, and the controller never hears", () => {
		const sink = controller();
		const onUserMove = vi.fn();
		const moves = viewMoves(sink, onUserMove);
		const followed = vi.fn();
		moves.subscribe(followed);
		const turnTowards = vi.fn((_side: 1 | -1, _quiet?: boolean) => true);
		const edgeTurn = quietMoves(moves).edgeTurn({ turnTowards } as unknown as PageLayout);

		expect(edgeTurn(1)).toBe(true);
		expect(turnTowards).toHaveBeenCalledWith(1, true);
		expect(followed).toHaveBeenCalledTimes(1);
		expect(sink.turn, "a heard turn would save and could browse").not.toHaveBeenCalled();
		expect(onUserMove).not.toHaveBeenCalled();

		turnTowards.mockReturnValue(false);
		expect(edgeTurn(1)).toBe(false);
		expect(followed, "nothing moved at the book's end").toHaveBeenCalledTimes(1);
	});

	it("a jump's seek tells the selection the words moved, so a bar whose words left the screen closes", () => {
		const moves = viewMoves(controller());
		const followed = vi.fn();
		moves.subscribe(followed);
		const seek = vi.fn(() => 42);
		const view = quietMoves(moves).ofView({ seek } as unknown as PositionView);

		expect(view.seek({ word: 42 } as never)).toBe(42);
		expect(followed).toHaveBeenCalledTimes(1);
	});
});
