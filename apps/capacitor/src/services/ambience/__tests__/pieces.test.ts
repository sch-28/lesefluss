import { describe, expect, it } from "vitest";
import { IS_PIANO_ON, offeredPieces, PIANO_PIECES, PIECE_CANDIDATES } from "../pieces";
import manifest from "../pieces.json";

describe("the pieces the app offers", () => {
	it("are none while piano is off or the manifest is a draft", () => {
		expect(offeredPieces(false, false)).toEqual([]);
		expect(offeredPieces(true, true)).toEqual([]);
		expect(offeredPieces(true, false)).toBe(PIECE_CANDIDATES);
	});

	it("are the approved pieces, and the constant alone takes them out", () => {
		expect(PIECE_CANDIDATES.map(({ id }) => id)).toEqual([
			"bach-prelude-c-major",
			"bach-goldberg-aria",
			"beethoven-moonlight-1",
			"satie-gymnopedie-1",
			"debussy-clair-de-lune",
		]);
		expect(offeredPieces(true, manifest.draft)).toBe(PIECE_CANDIDATES);
		expect(offeredPieces(false, manifest.draft)).toEqual([]);
		expect(PIANO_PIECES).toEqual(IS_PIANO_ON ? PIECE_CANDIDATES : []);
	});
});
