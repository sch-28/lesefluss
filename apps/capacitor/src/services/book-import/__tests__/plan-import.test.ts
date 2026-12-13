import { PAGE_FILE_CAPS, TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { assertNamedIfGeneric, assertNotPlainRar, isCbr, routeOf } from "../sources/plan-import";

const large = TEXT_IMPORT_MAX_BYTES + 1;

const codeOf = (work: () => unknown) => {
	try {
		return work();
	} catch (err) {
		return (err as Error).message;
	}
};

describe("routeOf", () => {
	it("reads a small comic whole, like any small file", () => {
		expect(routeOf({ name: "a.cbz", size: 1000 })).toEqual({ kind: "whole" });
	});

	it("copies a large comic into the store first, by its name or its type", () => {
		expect(routeOf({ name: "Saga.CBZ", size: large })).toEqual({
			kind: "stored",
			extension: "cbz",
		});
		expect(
			routeOf({ name: "Saga", mimeType: "application/vnd.comicbook+zip", size: large }),
		).toEqual({
			kind: "stored",
			extension: "cbz",
		});
		expect(routeOf({ name: "a.pdf", size: large })).toEqual({ kind: "stored", extension: "pdf" });
	});

	it("refuses a comic past its cap with its own code, and a large plain zip as too large", () => {
		expect(codeOf(() => routeOf({ name: "a.cbz", size: PAGE_FILE_CAPS.cbz + 1 }))).toBe(
			"COMIC_TOO_LARGE",
		);
		expect(codeOf(() => routeOf({ name: "a.zip", mimeType: "application/zip", size: large }))).toBe(
			"FILE_TOO_LARGE",
		);
	});

	it("lets a plain zip through to the parser, which tells a zipped FB2 from the rest", () => {
		expect(codeOf(() => assertNotPlainRar({ name: "Novel.fb2.ZIP", size: 10 }))).toBeUndefined();
		expect(codeOf(() => assertNotPlainRar({ name: "Photos.zip", size: 10 }))).toBeUndefined();
	});

	it("refuses a file of unknown type unless its name says what it is", () => {
		const generic = "application/octet-stream";
		expect(
			codeOf(() => assertNamedIfGeneric({ name: "Book.fb2", mimeType: generic, size: 10 })),
		).toBeUndefined();
		expect(
			codeOf(() => assertNamedIfGeneric({ name: "Book.fb2.zip", mimeType: generic, size: 10 })),
		).toBeUndefined();
		for (const name of ["Book.azw3", "Book.mobi", "Book.kfx"]) {
			expect(
				codeOf(() => assertNamedIfGeneric({ name, mimeType: generic, size: 10 })),
				name,
			).toBeUndefined();
		}
		expect(
			codeOf(() => assertNamedIfGeneric({ name: "song.mp3", mimeType: generic, size: 10 })),
		).toBe("FORMAT_UNSUPPORTED");
		expect(
			codeOf(() =>
				assertNamedIfGeneric({ name: "download", mimeType: "application/pdf", size: 10 }),
			),
		).toBeUndefined();
	});

	it("refuses a RAR not named .cbr the same way, with its own code", () => {
		expect(codeOf(() => assertNotPlainRar({ name: "Photos.rar", size: 10 }))).toBe("RAR_NOT_COMIC");
	});
});

describe("isCbr", () => {
	it("knows a CBR by its name or its own MIME type, not by a generic one", () => {
		expect(isCbr({ name: "Saga 01.CBR" })).toBe(true);
		expect(isCbr({ name: "Saga", mimeType: "application/x-cbr" })).toBe(true);
		expect(isCbr({ name: "Saga", mimeType: "application/vnd.comicbook-rar" })).toBe(true);
		expect(isCbr({ name: "Saga.rar", mimeType: "application/vnd.rar" })).toBe(false);
		expect(isCbr({ name: "Saga.cbz" })).toBe(false);
	});
});
