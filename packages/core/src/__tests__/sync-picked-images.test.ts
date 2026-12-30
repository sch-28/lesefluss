import { describe, expect, it } from "vitest";
import {
	BOOK_CUSTOM_COVER_MAX_CHARS,
	GLOSSARY_IMAGE_MAX_CHARS,
	isInlineImage,
	SyncBookSchema,
	SyncGlossaryEntrySchema,
} from "../sync";

const b64 = (bytes: readonly number[] | string) =>
	btoa(typeof bytes === "string" ? bytes : String.fromCharCode(...bytes));
const PNG = `data:image/png;base64,${b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])}`;
const SVG = `data:image/svg+xml;base64,${b64("<svg onload=alert(1)>")}`;
const padded = (max: number) => PNG + "A".repeat(max - PNG.length + 4);

const book = (fields: Record<string, unknown> = {}) => ({
	bookId: "deadbeef",
	title: "T",
	author: null,
	fileSize: 1,
	wordCount: 1,
	wordPosition: 0,
	deleted: false,
	updatedAt: 1,
	...fields,
});

const entry = (fields: Record<string, unknown> = {}) => ({
	entryId: "e1",
	bookId: null,
	label: "Kaladin",
	notes: null,
	color: "#64B5F6",
	hideMarker: false,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
	...fields,
});

describe("isInlineImage", () => {
	it("holds each kind of picture to its own cap", () => {
		expect(isInlineImage(PNG, GLOSSARY_IMAGE_MAX_CHARS)).toBe(true);
		expect(isInlineImage(padded(GLOSSARY_IMAGE_MAX_CHARS), GLOSSARY_IMAGE_MAX_CHARS)).toBe(false);
		expect(isInlineImage(padded(GLOSSARY_IMAGE_MAX_CHARS), BOOK_CUSTOM_COVER_MAX_CHARS)).toBe(true);
	});

	it("refuses SVG", () => {
		expect(isInlineImage(SVG, BOOK_CUSTOM_COVER_MAX_CHARS)).toBe(false);
	});
});

describe("SyncBookSchema custom cover", () => {
	it("leaves both fields out for an older client", () => {
		const parsed = SyncBookSchema.parse(book());
		expect(parsed.customCover).toBeUndefined();
		expect(parsed.customCoverUpdatedAt).toBeUndefined();
	});

	it("takes a picture or a reset with its stamp", () => {
		expect(
			SyncBookSchema.parse(book({ customCover: PNG, customCoverUpdatedAt: 5 })).customCover,
		).toBe(PNG);
		expect(
			SyncBookSchema.parse(book({ customCover: null, customCoverUpdatedAt: 5 })).customCover,
		).toBeNull();
	});

	it("refuses SVG, oversize pictures and a bad stamp", () => {
		expect(SyncBookSchema.safeParse(book({ customCover: SVG })).success).toBe(false);
		expect(
			SyncBookSchema.safeParse(book({ customCover: padded(BOOK_CUSTOM_COVER_MAX_CHARS) })).success,
		).toBe(false);
		expect(SyncBookSchema.safeParse(book({ customCoverUpdatedAt: -1 })).success).toBe(false);
	});
});

describe("SyncGlossaryEntrySchema image", () => {
	it("is optional, nullable and capped", () => {
		expect(SyncGlossaryEntrySchema.parse(entry()).image).toBeUndefined();
		expect(SyncGlossaryEntrySchema.parse(entry({ image: null })).image).toBeNull();
		expect(SyncGlossaryEntrySchema.parse(entry({ image: PNG })).image).toBe(PNG);
		expect(SyncGlossaryEntrySchema.safeParse(entry({ image: SVG })).success).toBe(false);
		expect(
			SyncGlossaryEntrySchema.safeParse(entry({ image: padded(GLOSSARY_IMAGE_MAX_CHARS) })).success,
		).toBe(false);
	});
});
