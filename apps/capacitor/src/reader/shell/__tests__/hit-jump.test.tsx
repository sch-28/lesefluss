import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import { useShowHit } from "../hit-jump";
import type { HitsController } from "../hit-steps";
import type { SearchHits } from "../search-hits";

const hits: SearchHits = {
	spans: [{ start: 900, end: 901 }],
	marks: [{ start: 900, end: 901 }],
	index: 0,
	isCapped: false,
};

let show: (next: SearchHits | null, isStep?: boolean) => boolean = () => false;

function Harness(props: { goToWord: (word: number) => void; controller?: HitsController }) {
	const [shown, setShown] = useState<SearchHits | null>(null);
	show = useShowHit(setShown, props.goToWord, props.controller);
	return shown ? <div data-testid="hit-bar" /> : null;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("useShowHit", () => {
	it("takes the view to a hit only once the hit bar is laid out, so the hit lands above it", async () => {
		const barAtJump: boolean[] = [];
		const goToWord = vi.fn(() => {
			barAtJump.push(document.querySelector('[data-testid="hit-bar"]') !== null);
		});
		view = await render(<Harness goToWord={goToWord} />);
		await act(async () => {
			show(hits);
		});
		expect(goToWord).toHaveBeenCalledWith(900);
		expect(barAtJump).toEqual([true]);
	});

	it("leaves a ▲/▼ step out of the jump steps", async () => {
		const goToWord = vi.fn();
		const unrecorded = vi.fn((move: () => void) => move());
		const controller = { onBrowse: () => () => {}, unrecorded } as HitsController;
		view = await render(<Harness goToWord={goToWord} controller={controller} />);
		await act(async () => {
			show(hits, true);
		});
		expect(unrecorded).toHaveBeenCalledTimes(1);
		expect(goToWord).toHaveBeenCalledWith(900);
	});
});
