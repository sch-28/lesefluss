// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { NavigationSink } from "../../layouts/layout";
import { scrollScreen, viewMoves } from "../view-moves";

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

	it("N26: a turn hands the controller how long its page slides in", () => {
		const sink = controller();
		viewMoves(sink).sink.turn(200);
		expect(sink.turn).toHaveBeenCalledWith(200);
	});

	describe("LESE-255: a screen scroll", () => {
		const scrolled = (isEink: boolean, isReduced: boolean) => {
			vi.stubGlobal("document", {
				documentElement: { classList: { contains: (name: string) => isEink && name === "eink" } },
			});
			vi.stubGlobal("window", { matchMedia: () => ({ matches: isReduced }) });
			const scrollBy = vi.fn();
			const viewport = { clientHeight: 800, scrollBy } as unknown as HTMLElement;
			scrollScreen(viewport, controller(), 1);
			vi.unstubAllGlobals();
			return scrollBy.mock.calls[0]?.[0] as ScrollToOptions;
		};

		it("glides by default", () => {
			expect(scrolled(false, false).behavior).toBe("smooth");
		});

		it("jumps at once in e-ink and under reduced motion", () => {
			expect(scrolled(true, false).behavior).toBe("auto");
			expect(scrolled(false, true).behavior).toBe("auto");
		});
	});
});
