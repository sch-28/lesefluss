import { describe, expect, it } from "vitest";
import type { GlossaryEntry } from "../../db/schema";
import { customCoverToSync, entryToSync } from "../index";

const PICTURE = "data:image/webp;base64,UklGRhAAAABXRUJQVlA4IA==";
const SVG = `data:image/svg+xml;base64,${btoa("<svg/>")}`;

describe("customCoverToSync", () => {
	it("sends a picture or a reset only once the user set one", () => {
		expect(
			customCoverToSync({ customCover: null, customCoverUpdatedAt: 0, deleted: false }),
		).toEqual({});
		expect(
			customCoverToSync({ customCover: PICTURE, customCoverUpdatedAt: 5, deleted: false }),
		).toEqual({ customCover: PICTURE, customCoverUpdatedAt: 5 });
		expect(
			customCoverToSync({ customCover: null, customCoverUpdatedAt: 5, deleted: false }),
		).toEqual({ customCover: null, customCoverUpdatedAt: 5 });
	});

	it("leaves out a deleted book and a picture the server would refuse", () => {
		expect(
			customCoverToSync({ customCover: PICTURE, customCoverUpdatedAt: 5, deleted: true }),
		).toEqual({});
		expect(
			customCoverToSync({ customCover: SVG, customCoverUpdatedAt: 5, deleted: false }),
		).toEqual({});
	});
});

describe("entryToSync image", () => {
	const entry = (image: string | null): GlossaryEntry => ({
		id: "e1",
		bookId: null,
		label: "Kaladin",
		notes: null,
		color: "#64B5F6",
		hideMarker: false,
		image,
		createdAt: 1,
		updatedAt: 2,
	});

	it("sends a valid picture and a removal", () => {
		expect(entryToSync(entry(PICTURE)).image).toBe(PICTURE);
		expect(entryToSync(entry(null)).image).toBeNull();
	});

	it("keeps a picture the server would refuse local instead of failing the push", () => {
		expect(entryToSync(entry(SVG))).not.toHaveProperty("image");
	});
});
