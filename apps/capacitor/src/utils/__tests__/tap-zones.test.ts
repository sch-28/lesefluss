import { describe, expect, it } from "vitest";
import { tapTurn } from "../tap-zones";

describe("tapTurn", () => {
	it("default: the right side goes forward, the left back, mirrored right to left", () => {
		expect(tapTurn(1, false)).toBe(1);
		expect(tapTurn(-1, false)).toBe(-1);
		expect(tapTurn(1, true)).toBe(-1);
		expect(tapTurn(-1, true)).toBe(1);
		expect(tapTurn(1, false, "default")).toBe(tapTurn(1, false));
	});

	it("swapped: the left side goes forward", () => {
		expect(tapTurn(-1, false, "swapped")).toBe(1);
		expect(tapTurn(1, false, "swapped")).toBe(-1);
		expect(tapTurn(1, true, "swapped")).toBe(1);
	});

	it("forward: both sides go forward, whatever the direction", () => {
		for (const side of [1, -1] as const)
			for (const rtl of [false, true]) expect(tapTurn(side, rtl, "forward")).toBe(1);
	});
});
