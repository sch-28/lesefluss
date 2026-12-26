import { describe, expect, it, vi } from "vitest";
import {
	CUSTOM_FONT_MAX_BYTES,
	checkFontFile,
	customFontFamily,
	fontNameFromBytes,
	fontNameFromFile,
	registerCustomFont,
	registeredCustomFont,
	renameRegisteredFont,
	sniffFontFormat,
} from "../custom-fonts";
import { sfntWithNames } from "./sfnt-fixture";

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
	it("shows the file name without its extension and style suffix (LESE-416.3)", () => {
		expect(fontNameFromFile("Atkinson_Hyperlegible-Regular.ttf")).toBe("Atkinson Hyperlegible");
		expect(fontNameFromFile("Roboto-VariableFont_wdth,wght.ttf")).toBe("Roboto");
		expect(fontNameFromFile("Inter[wght].woff2")).toBe("Inter");
		expect(fontNameFromFile("Lora-Bold.ttf")).toBe("Lora-Bold");
		expect(fontNameFromFile(".otf")).toBe("Font");
	});
});

describe("fontNameFromBytes (LESE-416.3)", () => {
	it("reads no name from a compressed WOFF2 file", () => {
		const bytes = new Uint8Array(
			sfntWithNames([{ platform: 3, language: 0x409, id: 1, text: "Fake" }]),
		);
		bytes.set([0x77, 0x4f, 0x46, 0x32]);
		expect(fontNameFromBytes(bytes.buffer)).toBeNull();
	});

	it("reads the typographic family before the family, in Windows English first", () => {
		expect(
			fontNameFromBytes(
				sfntWithNames([
					{ platform: 1, language: 0, id: 1, text: "Mac Name" },
					{ platform: 3, language: 0x409, id: 1, text: "Adwaita Sans" },
				]),
			),
		).toBe("Adwaita Sans");
		expect(
			fontNameFromBytes(
				sfntWithNames([
					{ platform: 3, language: 0x409, id: 1, text: "Inter Display Light" },
					{ platform: 3, language: 0x409, id: 16, text: "Inter Display" },
				]),
			),
		).toBe("Inter Display");
	});

	it("gives null for a file without a readable name", () => {
		expect(fontNameFromBytes(new ArrayBuffer(8))).toBeNull();
		expect(fontNameFromBytes(sfntWithNames([]))).toBeNull();
		expect(fontNameFromBytes(new TextEncoder().encode("wOF2xxxxxxxxxxxx").buffer)).toBeNull();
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

describe("renameRegisteredFont (LESE-416.3)", () => {
	it("renames the registered family and keeps its face", () => {
		const font = { id: "font:feedfacefeedface", name: "Old", format: "ttf" as const };
		const before = registerCustomFont(font, new ArrayBuffer(16));
		renameRegisteredFont(font.id, "New");
		const after = registeredCustomFont(font.id);
		expect(after).toMatchObject({ name: "New", label: "New", face: before.face });
		renameRegisteredFont("font:unknown", "Nope");
		expect(registeredCustomFont("font:unknown")).toBeUndefined();
	});
});
