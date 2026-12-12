// @vitest-environment node
import type { PDFPageProxy } from "pdfjs-dist";
import { describe, expect, it } from "vitest";
import { linesOfPage } from "../pdf-lines";

const item = (str: string, x: number, y: number, width: number) => ({
	str,
	transform: [12, 0, 0, 12, x, y],
	width,
	height: 12,
});

function pageOf(items: object[]) {
	return {
		getViewport: () => ({
			width: 600,
			height: 800,
			convertToViewportPoint: (x: number, y: number) => [x, 800 - y],
		}),
		getTextContent: async () => ({ items }),
	} as unknown as PDFPageProxy;
}

describe("a PDF page's lines", () => {
	it("keep each glyph run's box on the page, as fractions of it", async () => {
		const [line] = await linesOfPage(
			pageOf([item("world", 120, 400, 60), item("Hello ", 60, 400, 60)]),
		);
		expect(line.text).toBe("Hello world");
		expect(line.top).toBeCloseTo(388 / 800);
		expect(line.bottom).toBeCloseTo(0.5);
		expect(line.runs?.map((run) => run.text)).toEqual(["Hello ", "world"]);
		const box = line.runs?.[1].rect;
		expect(box?.x).toBeCloseTo(0.2);
		expect(box?.y).toBeCloseTo(388 / 800);
		expect(box?.width).toBeCloseTo(0.1);
		expect(box?.height).toBeCloseTo(12 / 800);
	});

	it("are none on a page without text, a scanned one", async () => {
		expect(await linesOfPage(pageOf([]))).toEqual([]);
	});
});
