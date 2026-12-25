import { describe, expect, it, vi } from "vitest";
import {
	CUSTOM_FONT_MAX_BYTES,
	checkFontFile,
	customFontFamily,
	fontNameFromFile,
	sniffFontFormat,
} from "../custom-fonts";

function fileStarting(head: number[] | string, size = 64): ArrayBuffer {
	const bytes = new Uint8Array(size);
	const start = typeof head === "string" ? [...head].map((c) => c.charCodeAt(0)) : head;
	bytes.set(start);
	return bytes.buffer;
}

describe("sniffFontFormat", () => {
	it("knows TTF, OTF and WOFF2 by their first bytes", () => {
		expect(sniffFontFormat(fileStarting([0, 1, 0, 0]))).toBe("ttf");
		expect(sniffFontFormat(fileStarting("true"))).toBe("ttf");
		expect(sniffFontFormat(fileStarting("OTTO"))).toBe("otf");
		expect(sniffFontFormat(fileStarting("wOF2"))).toBe("woff2");
	});

	it("refuses anything else, WOFF1 and tiny files included", () => {
		expect(sniffFontFormat(fileStarting("%PDF"))).toBeNull();
		expect(sniffFontFormat(fileStarting("wOFF"))).toBeNull();
		expect(sniffFontFormat(fileStarting("OTTO", 4))).toBeNull();
	});
});

describe("checkFontFile", () => {
	const loads = () => vi.fn().mockResolvedValue(undefined);

	it("accepts a font the browser can load", async () => {
		await expect(checkFontFile(fileStarting("OTTO"), loads())).resolves.toEqual({
			ok: true,
			format: "otf",
		});
	});

	it("refuses a file over the limit before reading it", async () => {
		const load = loads();
		await expect(
			checkFontFile(fileStarting("OTTO", CUSTOM_FONT_MAX_BYTES + 1), load),
		).resolves.toEqual({ ok: false, reason: "too-large" });
		expect(load).not.toHaveBeenCalled();
	});

	it("refuses a file that is not a font", async () => {
		await expect(checkFontFile(fileStarting("PK\u0003\u0004"), loads())).resolves.toEqual({
			ok: false,
			reason: "not-a-font",
		});
	});

	it("calls a font damaged when the browser cannot load it", async () => {
		const load = vi.fn().mockRejectedValue(new Error("OTS parsing error"));
		await expect(checkFontFile(fileStarting([0, 1, 0, 0]), load)).resolves.toEqual({
			ok: false,
			reason: "damaged",
		});
	});
});

describe("fontNameFromFile", () => {
	it("shows the file name without its extension", () => {
		expect(fontNameFromFile("Atkinson_Hyperlegible-Regular.ttf")).toBe(
			"Atkinson Hyperlegible-Regular",
		);
		expect(fontNameFromFile(".otf")).toBe("Font");
	});
});

describe("customFontFamily", () => {
	it("gives each file its own face name with a fallback", () => {
		const family = customFontFamily({ id: "font:0123456789abcdef", name: "Mine", format: "ttf" });
		expect(family.face).toBe("LF Custom 0123456789ab");
		expect(family.stack).toBe('"LF Custom 0123456789ab", sans-serif');
		expect(family.label).toBe("Mine");
	});
});
