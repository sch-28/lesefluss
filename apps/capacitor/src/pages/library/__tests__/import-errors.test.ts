import { describe, expect, it } from "vitest";
import { importErrorMessage } from "../import-errors";

const GENERIC = "Couldn't import this file";

describe("import refusal messages", () => {
	it.each([
		"IMPORT_DAMAGED",
		"IMPORT_PASSWORD",
		"IMPORT_DRM",
		"IMPORT_KFX",
		"IMPORT_UNSAFE_XML",
		"IMPORT_TOO_DEEP",
		"IMPORT_IMAGE_TOO_LARGE",
		"IMPORT_TOO_LARGE",
		"ZIP_NOT_COMIC",
	])("says why %s refused the book", (code) => {
		expect(importErrorMessage(new Error(code))).not.toBe(GENERIC);
	});

	it("names DRM, KFX and a password in the message", () => {
		expect(importErrorMessage(new Error("IMPORT_DRM"))).toMatch(/DRM/);
		expect(importErrorMessage(new Error("IMPORT_KFX"))).toMatch(/KFX.*AZW3 or EPUB/);
		expect(importErrorMessage(new Error("IMPORT_PASSWORD"))).toMatch(/password-protected/);
	});
});
