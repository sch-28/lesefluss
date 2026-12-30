import { describe, expect, it } from "vitest";
import { render } from "@/test/render";
import type { PageRenderer } from "../page-renderer";
import type { PageText } from "../page-text";
import { useWordTops, type WordTops } from "../word-top";

const text = {
	rotation: 0,
	lang: null,
	bookId: "scan",
	bookText: () => "",
	words: () => [
		{
			text: "kept",
			rects: [{ x: 0.3, y: 0.45, width: 0.1, height: 0.02 }],
			nth: { start: 0, end: 1 },
			book: 40,
		},
	],
	load: async () => [],
} satisfies PageText;

const pages = (crop: PageRenderer["cropOf"]): PageRenderer => ({
	pageCount: 1,
	size: () => ({ width: 100, height: 100 }),
	measure: async () => ({ width: 100, height: 100 }),
	draw: () => new Promise(() => {}),
	close: async () => {},
	cropOf: crop,
});

let tops: WordTops | undefined;
function Harness({ renderer }: { renderer: PageRenderer | null }) {
	tops = useWordTops(text, renderer);
	return null;
}

describe("a word's top on a page", () => {
	it("is a fraction of the trimmed page while Crop margins is on, of the whole one without (LESE-284)", async () => {
		const view = await render(
			<Harness renderer={pages(() => ({ x: 0.1, y: 0.2, width: 0.8, height: 0.5 }))} />,
		);
		expect(tops?.topOf(0, 40)).toBeCloseTo(0.5);
		await view.rerender(<Harness renderer={pages(() => null)} />);
		expect(tops?.topOf(0, 40)).toBeCloseTo(0.45);
		await view.rerender(<Harness renderer={null} />);
		expect(tops?.topOf(0, 40)).toBeCloseTo(0.45);
		view.unmount();
	});
});
