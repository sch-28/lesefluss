import { describe, expect, it } from "vitest";
import {
	chooseBounds,
	DEFAULT_HEIGHT,
	DEFAULT_WIDTH,
	MIN_HEIGHT,
	MIN_WIDTH,
	parseSaved,
} from "./window-state";

const PRIMARY = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } };

describe("chooseBounds", () => {
	it("opens at the default size without a saved state", () => {
		expect(chooseBounds(null, [PRIMARY])).toEqual({
			width: DEFAULT_WIDTH,
			height: DEFAULT_HEIGHT,
			maximized: false,
		});
	});

	it("restores size, position and maximised state on a connected display", () => {
		expect(
			chooseBounds({ x: 100, y: 50, width: 1000, height: 700, maximized: true }, [PRIMARY]),
		).toEqual({
			x: 100,
			y: 50,
			width: 1000,
			height: 700,
			maximized: true,
		});
	});

	it("centres a window saved on a monitor that is gone", () => {
		const bounds = chooseBounds({ x: 3000, y: 50, width: 1000, height: 700, maximized: false }, [
			PRIMARY,
		]);
		expect(bounds.x).toBeUndefined();
		expect(bounds.y).toBeUndefined();
	});

	it("never opens smaller than the minimum", () => {
		const bounds = chooseBounds({ width: 200, height: 100, maximized: false }, [PRIMARY]);
		expect(bounds).toMatchObject({ width: MIN_WIDTH, height: MIN_HEIGHT });
	});
});

describe("parseSaved", () => {
	it("refuses anything that is not a saved window", () => {
		expect(parseSaved(undefined)).toBeNull();
		expect(parseSaved({ width: "wide" })).toBeNull();
		expect(parseSaved({ width: 900, height: 700 })).toEqual({
			x: undefined,
			y: undefined,
			width: 900,
			height: 700,
			maximized: false,
		});
	});
});
