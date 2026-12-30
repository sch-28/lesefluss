import { describe, expect, it } from "vitest";
import {
	bookPictureKey,
	formatHavePictures,
	glossaryPictureKey,
	parseHavePictures,
	pictureFingerprint,
} from "../sync-pictures";

describe("have-pictures list", () => {
	it("round-trips covers by revision and glossary pictures by fingerprint", () => {
		const pictures = new Map([
			[bookPictureKey("ab12"), "1700000000000"],
			[glossaryPictureKey("e-1"), pictureFingerprint("data:image/png;base64,AAAA")],
		]);
		expect(parseHavePictures(formatHavePictures(pictures))).toEqual(pictures);
	});

	it("drops malformed entries instead of failing the pull", () => {
		const parsed = parseHavePictures(
			"b:ok@12,x:bad@1,b:nohash,g:e@zz,b:a,b@3, ,g:e2@0123456789abcdef",
		);
		expect(parsed).toEqual(
			new Map([
				["b:ok", "12"],
				["g:e2", "0123456789abcdef"],
			]),
		);
		expect(parseHavePictures(null).size).toBe(0);
		expect(parseHavePictures(undefined).size).toBe(0);
	});

	it("fingerprints a picture the same everywhere and tells pictures apart", () => {
		const a = pictureFingerprint("data:image/png;base64,AAAA");
		expect(a).toMatch(/^[0-9a-f]{16}$/);
		expect(pictureFingerprint("data:image/png;base64,AAAA")).toBe(a);
		expect(pictureFingerprint("data:image/png;base64,AAAB")).not.toBe(a);
	});
});
