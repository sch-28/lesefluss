import { describe, expect, it } from "vitest";
import { PageOptionsSchema, parsePageOptions, storedPageOptions } from "../page-files";

const base = { direction: "ltr", coverAlone: true } as const;

describe("a book's page colours, contrast and brightness", () => {
	it("parse alongside the older options", () => {
		expect(
			parsePageOptions(JSON.stringify({ ...base, colours: "dark", contrast: 130, brightness: 90 })),
		).toEqual({ ...base, colours: "dark", contrast: 130, brightness: 90 });
		expect(parsePageOptions(JSON.stringify(base))).toEqual(base);
	});

	it("refuse a colour, a fraction or a percent outside the range", () => {
		for (const bad of [
			{ colours: "invert" },
			{ contrast: 49 },
			{ contrast: 201 },
			{ contrast: 120.5 },
			{ brightness: 151 },
			{ brightness: "100" },
			{ filter: "invert(1)" },
		]) {
			expect(PageOptionsSchema.safeParse({ ...base, ...bad }).success, JSON.stringify(bad)).toBe(
				false,
			);
		}
	});

	it("are stored only away from their defaults, so an older server keeps taking the push", () => {
		expect(
			storedPageOptions({ ...base, colours: undefined, contrast: 100, brightness: 100 }),
		).toEqual(base);
		expect(storedPageOptions({ ...base, colours: "sepia", contrast: 80, offset: false })).toEqual({
			...base,
			colours: "sepia",
			contrast: 80,
		});
	});
});
