import { describe, expect, it, vi } from "vitest";
import { queries } from "../../db/queries";
import type { Book, GlossaryEntry } from "../../db/schema";
import { coversToPush, customCoverToSync, entryToSync } from "../index";

const PICTURE = "data:image/webp;base64,UklGRhAAAABXRUJQVlA4IA==";
const SVG = `data:image/svg+xml;base64,${btoa("<svg/>")}`;

describe("customCoverToSync", () => {
	it("sends a picture or a reset only once the user set one", () => {
		expect(customCoverToSync({ customCoverUpdatedAt: 0, deleted: false }, null)).toEqual({});
		expect(customCoverToSync({ customCoverUpdatedAt: 5, deleted: false }, PICTURE)).toEqual({
			customCover: PICTURE,
			customCoverUpdatedAt: 5,
		});
		expect(customCoverToSync({ customCoverUpdatedAt: 5, deleted: false }, null)).toEqual({
			customCover: null,
			customCoverUpdatedAt: 5,
		});
	});

	it("leaves out a picture not loaded for this push", () => {
		expect(customCoverToSync({ customCoverUpdatedAt: 5, deleted: false }, undefined)).toEqual({});
	});

	it("leaves out a deleted book and a picture the server would refuse", () => {
		expect(customCoverToSync({ customCoverUpdatedAt: 5, deleted: true }, PICTURE)).toEqual({});
		expect(customCoverToSync({ customCoverUpdatedAt: 5, deleted: false }, SVG)).toEqual({});
	});
});

describe("coversToPush", () => {
	const book = (id: string, customCoverUpdatedAt: number, deleted = false) =>
		({ id, customCoverUpdatedAt, deleted }) as Book;

	it("reads only the pictures the server does not hold at this revision", async () => {
		const read = vi
			.spyOn(queries, "getCustomCovers")
			.mockResolvedValue(new Map([["changed", PICTURE]]));
		const covers = await coversToPush(
			[
				book("held", 5),
				book("changed", 7),
				book("reset", 9),
				book("never", 0),
				book("gone", 4, true),
			],
			new Map([
				["b:held", "5"],
				["b:changed", "6"],
			]),
		);
		expect(read).toHaveBeenCalledWith(["changed", "reset"]);
		expect(covers).toEqual(
			new Map([
				["changed", PICTURE],
				["reset", null],
			]),
		);
		read.mockRestore();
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
