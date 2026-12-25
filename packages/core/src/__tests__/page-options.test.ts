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

describe("a book's page rotation", () => {
	it("parses each quarter turn and keeps the other options through a round trip", () => {
		for (const rotation of [90, 180, 270] as const) {
			const options = {
				...base,
				offset: true,
				colours: "dark",
				brightness: 120,
				rotation,
			} as const;
			expect(parsePageOptions(JSON.stringify(storedPageOptions(options)))).toEqual(options);
		}
	});

	it("refuses anything but a quarter turn", () => {
		for (const rotation of [45, 360, -90, "90", 90.5]) {
			expect(PageOptionsSchema.safeParse({ ...base, rotation }).success, String(rotation)).toBe(
				false,
			);
		}
	});

	it("leaves no rotation out of the stored options", () => {
		expect(storedPageOptions({ ...base, rotation: 0 })).toEqual(base);
		expect(storedPageOptions({ ...base, rotation: 270 })).toEqual({ ...base, rotation: 270 });
	});

	it("keeps hidden marks only while they are hidden, and refuses anything but a boolean", () => {
		expect(storedPageOptions({ ...base, marksHidden: false })).toEqual(base);
		const hidden = storedPageOptions({ ...base, marksHidden: true });
		expect(parsePageOptions(JSON.stringify(hidden))).toEqual({ ...base, marksHidden: true });
		expect(PageOptionsSchema.safeParse({ ...base, marksHidden: "yes" }).success).toBe(false);
	});

	it("keeps Crop margins only while it is on, and refuses anything but a boolean (LESE-284)", () => {
		expect(storedPageOptions({ ...base, cropMargins: false })).toEqual(base);
		const cropped = storedPageOptions({ ...base, cropMargins: true });
		expect(parsePageOptions(JSON.stringify(cropped))).toEqual({ ...base, cropMargins: true });
		expect(PageOptionsSchema.safeParse({ ...base, cropMargins: 1 }).success).toBe(false);
	});
});

describe("a page option a newer build added", () => {
	it("is kept verbatim beside the known ones, through storing and parsing", () => {
		const options = { ...base, rotation: 90, tilt: 3, filter: "invert(1)", wide: false, gap: null };
		expect(parsePageOptions(JSON.stringify(storedPageOptions(options as never)))).toEqual(options);
	});

	it("does not loosen a known key", () => {
		expect(parsePageOptions(JSON.stringify({ ...base, rotation: 45, tilt: 3 }))).toBeNull();
	});

	it("refuses objects, arrays, long strings and non-finite numbers as values", () => {
		for (const value of [{ a: 1 }, [1], "x".repeat(65), Number.POSITIVE_INFINITY]) {
			expect(PageOptionsSchema.safeParse({ ...base, tilt: value }).success, String(value)).toBe(
				false,
			);
		}
	});

	it("refuses prototype keys and keys outside the pattern", () => {
		for (const raw of [
			'{"direction":"ltr","coverAlone":true,"__proto__":{"polluted":true}}',
			'{"direction":"ltr","coverAlone":true,"constructor":1}',
			'{"direction":"ltr","coverAlone":true,"prototype":1}',
			'{"direction":"ltr","coverAlone":true,"toString":"x"}',
			'{"direction":"ltr","coverAlone":true,"9lives":1}',
			'{"direction":"ltr","coverAlone":true,"a-b":1}',
			`{"direction":"ltr","coverAlone":true,"${"k".repeat(33)}":1}`,
		]) {
			expect(PageOptionsSchema.safeParse(JSON.parse(raw)).success, raw).toBe(false);
		}
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	it("refuses more unknown keys or more bytes than the caps allow", () => {
		const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, i]));
		expect(PageOptionsSchema.safeParse({ ...base, ...many }).success).toBe(false);
		const sixteen = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, i]));
		expect(PageOptionsSchema.safeParse({ ...base, ...sixteen }).success).toBe(true);
		const big = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, "x".repeat(60)]));
		expect(PageOptionsSchema.safeParse({ ...base, ...big }).success).toBe(false);
	});

	it("counts only the unknown keys against the size cap, so setting a known option never refuses a pulled set", () => {
		const nearCap = Object.fromEntries(
			Array.from({ length: 14 }, (_, i) => [`k${i}`, "x".repeat(64)]),
		);
		expect(PageOptionsSchema.safeParse({ ...base, ...nearCap }).success).toBe(true);
		const allKnown = {
			...base,
			offset: true,
			colours: "dark",
			contrast: 150,
			brightness: 50,
			rotation: 90,
		};
		expect(PageOptionsSchema.safeParse({ ...allKnown, ...nearCap }).success).toBe(true);
	});

	it("refuses an unknown string jsonb cannot store", () => {
		for (const text of ["a\u0000b", "\ud800"]) {
			expect(PageOptionsSchema.safeParse({ ...base, later: text }).success, text).toBe(false);
		}
		expect(PageOptionsSchema.safeParse({ ...base, later: "\ud83d\ude00" }).success).toBe(true);
	});
});
