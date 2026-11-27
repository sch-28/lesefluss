import { PAGE_FILE_CAPS, TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { assertNotPlainZip, routeOf } from "../sources/plan-import";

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

	it("refuses a zip not named .cbz before reading it, with its own code", () => {
		expect(codeOf(() => assertNotPlainZip({ name: "Photos.ZIP", size: 10 }))).toBe("ZIP_NOT_COMIC");
		expect(
			codeOf(() => assertNotPlainZip({ name: "Saga.cbz", mimeType: "application/zip", size: 10 })),
		).toBeUndefined();
	});
});
