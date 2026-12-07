// @vitest-environment node
import { describe, expect, it } from "vitest";
import { placeAt, stripGeometry, yOf } from "../strip-geometry";

describe("the scroll strip's geometry", () => {
	const geometry = stripGeometry([1000, 2000, 500]);

	it("lays the pages one under another without a gap", () => {
		expect(geometry.tops).toEqual([0, 1000, 3000]);
		expect(geometry.total).toBe(3500);
	});

	it("names the page and the fraction down it for any y, and back", () => {
		expect(placeAt(geometry, 0)).toEqual({ page: 0, fraction: 0 });
		expect(placeAt(geometry, 1500)).toEqual({ page: 1, fraction: 0.25 });
		expect(placeAt(geometry, 3000)).toEqual({ page: 2, fraction: 0 });
		expect(placeAt(geometry, -50)).toEqual({ page: 0, fraction: 0 });
		expect(placeAt(geometry, 9000).page).toBe(2);
		expect(placeAt(geometry, 9000).fraction).toBeLessThan(1);
		expect(yOf(geometry, { page: 1, fraction: 0.25 })).toBe(1500);
	});

	it("C9y: a page's real size landing above, or a new width, keeps the place at the top", () => {
		const top = 1500;
		const place = placeAt(geometry, top);
		const measured = stripGeometry([1400, 2000, 500]);
		expect(yOf(measured, place)).toBe(1900);
		expect(placeAt(measured, yOf(measured, place))).toEqual(place);
		const wider = stripGeometry([2000, 4000, 1000]);
		expect(placeAt(wider, yOf(wider, place))).toEqual(place);
	});
});
