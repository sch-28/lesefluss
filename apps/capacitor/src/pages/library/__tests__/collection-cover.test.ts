import { describe, expect, it } from "vitest";
import { collectionCoverSrc } from "../collection-cover";

const covers = new Map([
	["aaaaaaaa", "data:image/png;base64,A"],
	["bbbbbbbb", "data:image/png;base64,B"],
]);
const members = [{ id: "aaaaaaaa" }, { id: "bbbbbbbb" }];

describe("collectionCoverSrc", () => {
	it("is null for the default fan", () => {
		expect(collectionCoverSrc({ coverBookId: null, coverImage: null }, members, covers)).toBeNull();
	});

	it("shows the picked member's cover", () => {
		expect(collectionCoverSrc({ coverBookId: "bbbbbbbb", coverImage: null }, members, covers)).toBe(
			"data:image/png;base64,B",
		);
	});

	it("a custom picture wins over a picked book", () => {
		expect(
			collectionCoverSrc(
				{ coverBookId: "bbbbbbbb", coverImage: "data:image/webp;base64,C" },
				members,
				covers,
			),
		).toBe("data:image/webp;base64,C");
	});

	it("falls back to the fan when the picked book left the collection or has no cover", () => {
		expect(
			collectionCoverSrc(
				{ coverBookId: "bbbbbbbb", coverImage: null },
				[{ id: "aaaaaaaa" }],
				covers,
			),
		).toBeNull();
		expect(
			collectionCoverSrc(
				{ coverBookId: "cccccccc", coverImage: null },
				[...members, { id: "cccccccc" }],
				covers,
			),
		).toBeNull();
	});
});
