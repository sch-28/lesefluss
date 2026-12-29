import { afterEach, describe, expect, it } from "vitest";
import { type Rendered, render } from "@/test/render";
import { drawTextPage } from "../fxl-frame";
import type { PageDrawing } from "../marks/page-drawing";
import { PageDrawingContext } from "../marks/page-drawing";
import { PageMarksLayer } from "../marks/page-marks-layer";
import { PageFrame } from "../page-frame";
import { isPaperPage, isPaperPixels, ORIGINAL_LOOK, type PageLook, pageFilter } from "../page-look";

const pixels = (
	light: number,
	total: number,
	picture: [number, number, number] = [200, 30, 30],
) => {
	const data = new Uint8ClampedArray(total * 4);
	for (let i = 0; i < total; i++) {
		const [r, g, b] = i < light ? [245, 243, 240] : picture;
		data.set([r, g, b, 255], i * 4);
	}
	return data;
};

describe("a page's look", () => {
	it("is no filter at all when left at Original", () => {
		expect(pageFilter(ORIGINAL_LOOK, true)).toBe("");
	});

	it("turns Dark into an inverted page with its hues turned back, on paper only", () => {
		const dark = { ...ORIGINAL_LOOK, colours: "dark" as const };
		expect(pageFilter(dark, true)).toBe("invert(0.9) hue-rotate(180deg)");
		expect(pageFilter(dark, false)).toBe("");
	});

	it("applies contrast and brightness to every page, a picture too", () => {
		const look = { colours: "dark" as const, contrast: 130, brightness: 90 };
		expect(pageFilter(look, false)).toBe("contrast(130%) brightness(90%)");
		expect(pageFilter(look, true)).toBe(
			"invert(0.9) hue-rotate(180deg) contrast(130%) brightness(90%)",
		);
	});

	it("tells a text page from a picture page by its light grey share", () => {
		expect(isPaperPixels(pixels(80, 100))).toBe(true);
		expect(isPaperPixels(pixels(40, 100))).toBe(false);
		expect(isPaperPixels(pixels(80, 100, [20, 20, 20]))).toBe(true);
		const yellowed = new Uint8ClampedArray(4 * 10);
		for (let i = 0; i < 10; i++) yellowed.set([240, 225, 195, 255], i * 4);
		expect(isPaperPixels(yellowed)).toBe(true);
		expect(isPaperPixels(new Uint8ClampedArray(0))).toBe(false);
	});
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

/** A canvas whose pixels read back as `rgba`, since happy-dom draws nothing. */
function canvasOf(rgba: Uint8ClampedArray) {
	const canvas = document.createElement("canvas");
	canvas.width = 10;
	canvas.height = 10;
	const create = document.createElement.bind(document);
	const sample = create("canvas");
	sample.getContext = (() => ({
		drawImage: () => {},
		getImageData: () => ({ data: rgba }),
	})) as unknown as HTMLCanvasElement["getContext"];
	return { canvas, sample, create };
}

async function frame(element: HTMLElement, look: PageLook, overlay?: React.ReactNode) {
	view = await render(
		<PageFrame
			size={{ width: 100, height: 150 }}
			state={{ status: "drawn", page: { element, scale: 1, release: () => {} } }}
			label="Page 1 of 1"
			isEink={false}
			onRetry={() => {}}
			onReadAsText={null}
			look={look}
			overlay={overlay}
		/>,
	);
	const holder = element.parentElement as HTMLElement;
	return {
		filter: holder.style.filter,
		sepia: view.container.querySelector("[data-testid=page-sepia]"),
	};
}

describe("a drawn page under a look", () => {
	it("on dark paper a black drawing turns light and a marker lightens instead of darkening (LESE-439.2)", async () => {
		const geom = { pts: [1, 2, 30, 40] };
		const marks = [
			{ id: "a", kind: "pen", color: "black", width: "thin", geom },
			{ id: "b", kind: "highlighter", color: "red", width: "thin", geom },
		];
		const store = {
			subscribe: () => () => {},
			subscribeLive: () => () => {},
			version: () => 0,
			live: () => null,
			marksOn: () => marks,
			note: () => null,
			picked: () => null,
		};
		const drawing = { marks: store, rotation: 0, isOn: false, isHidden: false };
		const strokes = async (look: PageLook, page: HTMLElement = document.createElement("div")) => {
			const layer = (
				<PageDrawingContext.Provider value={drawing as unknown as PageDrawing}>
					<PageMarksLayer index={0} size={{ width: 100, height: 150 }} />
				</PageDrawingContext.Provider>
			);
			await frame(page, look, layer);
			const drawn = [...(view?.container.querySelectorAll<SVGPathElement>("svg path") ?? [])].map(
				(path) => [path.getAttribute("stroke"), path.style.mixBlendMode],
			);
			view?.unmount();
			return drawn;
		};
		expect(await strokes(ORIGINAL_LOOK)).toEqual([
			["#1c1917", ""],
			["#dc2626", "multiply"],
		]);
		expect(await strokes({ ...ORIGINAL_LOOK, colours: "dark" })).toEqual([
			["#e7e5e4", ""],
			["#dc2626", "screen"],
		]);
		const { canvas, sample, create } = canvasOf(pixels(10, 100));
		document.createElement = ((tag: string) =>
			tag === "canvas" ? sample : create(tag)) as typeof document.createElement;
		try {
			expect(
				await strokes({ ...ORIGINAL_LOOK, colours: "dark" }, canvas),
				"a picture page stays light under Dark",
			).toEqual([
				["#1c1917", ""],
				["#dc2626", "multiply"],
			]);
		} finally {
			document.createElement = create;
		}
	});

	it("a text page goes dark, a picture page keeps its colours and takes only contrast", async () => {
		const dark = { colours: "dark" as const, contrast: 120, brightness: 100 };
		const text = document.createElement("div");
		expect((await frame(text, dark)).filter).toBe("invert(0.9) hue-rotate(180deg) contrast(120%)");
		view?.unmount();
		const { canvas, sample, create } = canvasOf(pixels(10, 100));
		document.createElement = ((tag: string) =>
			tag === "canvas" ? sample : create(tag)) as typeof document.createElement;
		try {
			expect((await frame(canvas, dark)).filter).toBe("contrast(120%)");
		} finally {
			document.createElement = create;
		}
	});

	it("a fixed-layout page with text goes dark, one of only a picture keeps its colours", async () => {
		const text = drawTextPage("<p>Chapter one</p>", { width: 600, height: 800 }, 1);
		const picture = drawTextPage(
			'<img src="data:image/png;base64,AA==" alt="">',
			{ width: 600, height: 800 },
			1,
		);
		const dark = { ...ORIGINAL_LOOK, colours: "dark" as const };
		expect((await frame(text.element, dark)).filter).toBe("invert(0.9) hue-rotate(180deg)");
		expect((await frame(picture.element, dark)).filter).toBe("");
		text.release();
		picture.release();
	});

	it("a scanned text page, a canvas of light paper, goes dark", async () => {
		const { canvas, sample, create } = canvasOf(pixels(90, 100));
		document.createElement = ((tag: string) =>
			tag === "canvas" ? sample : create(tag)) as typeof document.createElement;
		try {
			expect((await frame(canvas, { ...ORIGINAL_LOOK, colours: "dark" })).filter).toBe(
				"invert(0.9) hue-rotate(180deg)",
			);
		} finally {
			document.createElement = create;
		}
	});

	it("a comic page shown as an image is sampled like a canvas, and a released one keeps its colours (LESE-348)", async () => {
		const dark = { ...ORIGINAL_LOOK, colours: "dark" as const };
		const imageOf = (rgba: Uint8ClampedArray) => {
			const { sample, create } = canvasOf(rgba);
			document.createElement = ((tag: string) =>
				tag === "canvas" ? sample : create(tag)) as typeof document.createElement;
			const image = create("img");
			image.width = image.height = 10;
			return { image, create };
		};
		const colour = imageOf(pixels(10, 100));
		try {
			expect((await frame(colour.image, dark)).filter).toBe("");
		} finally {
			document.createElement = colour.create;
		}
		view?.unmount();
		const paper = imageOf(pixels(90, 100));
		try {
			expect((await frame(paper.image, dark)).filter).toBe("invert(0.9) hue-rotate(180deg)");
		} finally {
			document.createElement = paper.create;
		}
		expect(isPaperPage(document.createElement("img"))).toBe(false);
	});

	it("Sepia tints a text page and leaves a picture page as drawn", async () => {
		const sepia = { ...ORIGINAL_LOOK, colours: "sepia" as const };
		const shown = await frame(document.createElement("div"), sepia);
		expect(shown.sepia).not.toBeNull();
		expect(shown.filter).toBe("");
		view?.unmount();
		const unreadable = document.createElement("canvas");
		expect((await frame(unreadable, sepia)).sepia).toBeNull();
	});

	it("Original leaves every page without filter or tint", async () => {
		const shown = await frame(document.createElement("div"), ORIGINAL_LOOK);
		expect(shown).toEqual({ filter: "", sepia: null });
	});

	it("samples a page once, and a canvas that cannot be read keeps its colours", () => {
		const empty = document.createElement("canvas");
		empty.width = 0;
		expect(isPaperPage(empty)).toBe(false);
		empty.width = 10;
		expect(isPaperPage(empty)).toBe(false);
	});
});
