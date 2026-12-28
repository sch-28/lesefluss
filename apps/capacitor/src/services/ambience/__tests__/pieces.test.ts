import { describe, expect, it } from "vitest";
import { offeredPieces, PIECE_CANDIDATES } from "../pieces";

describe("the pieces the app offers", () => {
	it("are none while piano is off or the manifest is a draft", () => {
		expect(offeredPieces(false, false)).toEqual([]);
		expect(offeredPieces(true, true)).toEqual([]);
		expect(offeredPieces(true, false)).toBe(PIECE_CANDIDATES);
	});
});
