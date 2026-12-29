// @vitest-environment node
import { degrees, PDFDocument } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import {
	applyMatrix,
	displaySpaceOf,
	normalizedRotation,
	notePaperRgb,
	strokedMark,
} from "../geometry";

const box = { x0: 20, y0: 30, x1: 420, y1: 630 };

describe("displaySpaceOf", () => {
	it.each([
		0, 90, 180, 270,
	] as const)("maps the reader's unturned page onto PDF space as pdf.js does, /Rotate %i", async (rotate) => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([500, 700]);
		page.setCropBox(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
		page.setRotation(degrees(rotate));
		const pdf = await getDocument({ data: await doc.save() }).promise;
		const viewport = (await pdf.getPage(1)).getViewport({ scale: 1 });
		const space = displaySpaceOf({ ...box, rotate });
		expect([space.width, space.height]).toEqual([viewport.width, viewport.height]);
		for (const [u, v] of [
			[0, 0],
			[space.width, 0],
			[37, 211],
			[space.width, space.height],
		]) {
			const [px, py] = viewport.convertToPdfPoint(u, v);
			const mapped = applyMatrix(space.matrix, u, v);
			expect(mapped.x).toBeCloseTo(px, 6);
			expect(mapped.y).toBeCloseTo(py, 6);
		}
		await pdf.cleanup();
	});

	it("reads any multiple of 90 as one of the four turns", () => {
		expect([-90, 450, 540, 0, 360, 45].map(normalizedRotation)).toEqual([270, 90, 180, 0, 0, 0]);
	});
});

describe("strokedMark", () => {
	it("puts a shape where its units fall on a page that is not square", () => {
		const rect = strokedMark(
			{
				kind: "rect",
				color: "blue",
				width: "thin",
				geom: { x1: 1000, y1: 2000, x2: 5000, y2: 9000 },
				text: null,
			},
			400,
			600,
		);
		expect(rect?.path).toEqual([
			{ op: "M", x: 40, y: 120 },
			{ op: "L", x: 200, y: 120 },
			{ op: "L", x: 200, y: 540 },
			{ op: "L", x: 40, y: 540 },
			{ op: "Z" },
		]);
		const arrow = strokedMark(
			{
				kind: "arrow",
				color: "pink",
				width: "thin",
				geom: { x1: 0, y1: 10000, x2: 10000, y2: 5000 },
				text: null,
			},
			400,
			600,
		);
		expect(arrow?.path.slice(0, 2)).toEqual([
			{ op: "M", x: 0, y: 600 },
			{ op: "L", x: 400, y: 300 },
		]);
	});

	it("draws a single-point pen stroke as a dot", () => {
		const mark = strokedMark(
			{ kind: "pen", color: "blue", width: "thin", geom: { pts: [5000, 5000] }, text: null },
			200,
			100,
		);
		expect(mark?.path).toHaveLength(2);
	});

	it("keeps the highlighter see-through and wider than the pen", () => {
		const geom = { pts: [0, 0, 10000, 10000] };
		const pen = strokedMark(
			{ kind: "pen", color: "yellow", width: "medium", geom, text: null },
			100,
			100,
		);
		const marker = strokedMark(
			{ kind: "highlighter", color: "yellow", width: "medium", geom, text: null },
			100,
			100,
		);
		expect(marker?.isMarker).toBe(true);
		expect(pen?.isMarker).toBe(false);
		expect(marker?.lineWidth).toBeGreaterThan(pen?.lineWidth ?? 0);
	});

	it("has no stroke for a note", () => {
		expect(
			strokedMark(
				{ kind: "text", color: "pink", width: "thin", geom: { x: 0, y: 0, w: 3500 }, text: "hi" },
				1,
				1,
			),
		).toBeNull();
	});

	it.each([
		["black", 0x1c, 0x19, 0x17],
		["red", 0xdc, 0x26, 0x26],
		["blue", 0x3b, 0x82, 0xf6],
		["green", 0x22, 0xc5, 0x5e],
		["yellow", 0xea, 0xb3, 0x08],
		["pink", 0xec, 0x48, 0x99],
		["teal", 0x78, 0x71, 0x6c],
	])("draws %s, a colour of a later release in grey (LESE-439.2)", (color, r, g, b) => {
		const pen = strokedMark(
			{ kind: "pen", color, width: "thin", geom: { pts: [0, 0, 9, 9] }, text: null },
			100,
			100,
		);
		expect(pen?.color).toEqual({ r: r / 255, g: g / 255, b: b / 255 });
	});

	it("mixes a note's paper as 22% of its colour into white", () => {
		const paper = notePaperRgb("blue");
		expect(paper.r).toBeCloseTo((0x3b / 255) * 0.22 + 0.78, 6);
	});
});
