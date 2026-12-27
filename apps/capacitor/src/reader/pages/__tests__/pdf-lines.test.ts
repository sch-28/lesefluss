// @vitest-environment node
import type { PDFPageProxy } from "pdfjs-dist";
import { describe, expect, it } from "vitest";
import { glyphsOf } from "../glyph-advances";
import { linesOfPage } from "../pdf-lines";

const item = (str: string, x: number, y: number, width: number, fontName = "g_f1") => ({
	str,
	fontName,
	transform: [12, 0, 0, 12, x, y],
	width,
	height: 12,
});

function pageOf(
	items: object[],
	styles: Record<string, { fontFamily: string; ascent?: number; descent?: number }> = {},
) {
	return {
		getViewport: () => ({
			width: 600,
			height: 800,
			convertToViewportPoint: (x: number, y: number) => [x, 800 - y],
		}),
		getTextContent: async () => ({ items, styles }),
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
		expect(box?.y).toBeCloseTo((400 - 0.8 * 12) / 800);
		expect(box?.width).toBeCloseTo(0.1);
		expect(box?.height).toBeCloseTo((1.02 * 12) / 800);
	});

	it("reach a run's box from the font's ascent down past its descenders (LESE-432.5 ac-1)", async () => {
		const [line] = await linesOfPage(
			pageOf([item("spy", 60, 400, 60), item("glass", 120, 400, 60, "g_f2")], {
				g_f1: { fontFamily: "serif", ascent: 0.9, descent: -0.21 },
				g_f2: { fontFamily: "serif", ascent: 0.7, descent: -0.3 },
			}),
		);
		for (const run of line.runs ?? []) {
			expect(run.rect.y).toBeCloseTo((400 - 0.9 * 12) / 800);
			expect(run.rect.y + run.rect.height).toBeCloseTo((400 + 0.3 * 12) / 800);
		}
		expect(line.bottom).toBeCloseTo(0.5);
	});

	it("leave a leader's wide dots out of the words before it, so a word's box stays on it (LESE-432.5 ac-1)", async () => {
		const [line] = await linesOfPage(
			pageOf([item("wide . . . . .", 60, 400, 190), item("35", 260, 400, 20)], {
				g_f1: { fontFamily: "serif" },
			}),
			(chars) => chars.map(() => 1),
		);
		const run = line.runs?.[0];
		const word = run && glyphsOf(run, [...run.text])[3];
		// "35" shows a character 10 wide, so "wide" is 40 wide and ends at 100, not at 60 + 4/14 of 190.
		expect(((word?.x0 ?? 0) + (word?.width ?? 0)) * 600).toBeCloseTo(100);
	});

	it("carry each character's advance in the run's font, for word boxes a proportional font fits (LESE-413.8 ac-1)", async () => {
		const measured: string[] = [];
		const measure = (chars: readonly string[], family: string) => {
			measured.push(family);
			return chars.map((char) => (char === "W" ? 3 : 1));
		};
		const [line] = await linesOfPage(
			pageOf([item("Wit", 60, 400, 30)], { g_f1: { fontFamily: "serif" } }),
			measure,
		);
		expect(measured).toEqual(["serif"]);
		expect(line.runs?.[0].advances).toEqual([3, 1, 1]);
	});

	it("leave the advances out where the font or a measure is missing", async () => {
		const [line] = await linesOfPage(pageOf([item("Wit", 60, 400, 30)]), () => [1, 1, 1]);
		expect(line.runs?.[0].advances).toBeUndefined();
		const [unmeasured] = await linesOfPage(
			pageOf([item("Wit", 60, 400, 30)], { g_f1: { fontFamily: "serif" } }),
			() => null,
		);
		expect(unmeasured.runs?.[0].advances).toBeUndefined();
	});

	it("part runs a gap parts, as two columns on one baseline, and join runs that abut (LESE-414.2)", async () => {
		const [line] = await linesOfPage(
			pageOf([
				item("Elbphilharmonie Hamburg", 60, 400, 140),
				item("Der auf", 320, 400, 40),
				item("Tick", 400, 400, 22),
				item("et", 422, 400, 11),
			]),
		);
		expect(line.text).toBe("Elbphilharmonie Hamburg Der auf Ticket");
		expect(line.runs?.map((run) => run.spaced ?? false)).toEqual([false, true, true, false]);
	});

	it("are none on a page without text, a scanned one", async () => {
		expect(await linesOfPage(pageOf([]))).toEqual([]);
	});
});
