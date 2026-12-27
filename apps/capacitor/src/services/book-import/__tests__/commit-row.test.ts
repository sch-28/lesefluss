import type { BookPayload } from "@lesefluss/book-import";
import { BOOK_SOURCE_PATH_MAX } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { buildImportedBookRow } from "../commit";
import type { ImportOverrides } from "../types";

const payload: BookPayload = {
	content: "body text",
	title: "Microsoft Word - draft3.docx",
	author: "Unknown",
	fileFormat: "pdf",
};

const stamps = { id: "deadbeef", addedAt: 1000, size: 9 };

function makeOverrides(over: Partial<ImportOverrides> = {}): ImportOverrides {
	return {
		title: "The Raven",
		author: "Edgar Allan Poe",
		description: null,
		language: null,
		status: null,
		rating: null,
		review: null,
		tags: null,
		...over,
	};
}

describe("buildImportedBookRow", () => {
	it("counts a page book's position in pages and keeps its file's fingerprint as the source", () => {
		const row = buildImportedBookRow({ ...payload, content: "", pageCount: 300 }, {}, undefined, {
			...stamps,
			stored: { filePath: "originals/ab.pdf", sha256: "ab", format: "pdf" },
		});
		expect(row).toMatchObject({
			positionUnit: "page",
			wordCount: 300_000,
			sourceSha256: "ab",
			originalSha256: "ab",
		});
	});

	it("keeps a comic's own reading direction as unstamped page options, so it never syncs out", () => {
		const comic = { ...payload, content: "", fileFormat: "cbz" as const, pageCount: 20 };
		const rtl = buildImportedBookRow({ ...comic, pageDirection: "rtl" }, {}, undefined, stamps);
		expect(JSON.parse(rtl.pageOptions ?? "")).toEqual({ direction: "rtl", coverAlone: true });
		expect(rtl.pageOptionsUpdatedAt).toBeUndefined();
		expect(buildImportedBookRow(comic, {}, undefined, stamps).pageOptions).toBeUndefined();
		expect(
			buildImportedBookRow({ ...payload, pageDirection: "rtl" }, {}, undefined, stamps).pageOptions,
			"a book of words has no page options",
		).toBeUndefined();
	});

	it("leaves a book of words on the word unit", () => {
		const row = buildImportedBookRow(payload, {}, undefined, stamps);
		expect(row.positionUnit).toBeUndefined();
		expect(row.wordCount).toBeUndefined();
	});

	// The whole point of the confirm step: what the reader typed beats what the
	// parser guessed, and a PDF that parsed its title from a filename is exactly
	// the case it exists for.
	it("takes the reader's corrections over the parsed values", () => {
		const row = buildImportedBookRow(payload, {}, makeOverrides(), stamps);
		expect(row.title).toBe("The Raven");
		expect(row.author).toBe("Edgar Allan Poe");
	});

	it("carries the metadata the reader set while confirming", () => {
		const row = buildImportedBookRow(
			payload,
			{},
			makeOverrides({
				status: "want",
				rating: 7,
				tags: '["poetry"]',
				description: "A blurb",
				review: "Notes",
				language: "en",
			}),
			stamps,
		);
		expect(row).toMatchObject({
			status: "want",
			rating: 7,
			tags: '["poetry"]',
			description: "A blurb",
			review: "Notes",
			language: "en",
		});
	});

	// An author cleared in the sheet must stay cleared rather than falling back
	// to the parser's guess.
	it("honours a cleared author instead of reviving the parsed one", () => {
		const row = buildImportedBookRow(payload, {}, makeOverrides({ author: null }), stamps);
		expect(row.author).toBeNull();
	});

	// The catalog commits without showing the sheet.
	it("keeps the parsed values when no corrections were made", () => {
		const row = buildImportedBookRow(payload, {}, undefined, stamps);
		expect(row.title).toBe("Microsoft Word - draft3.docx");
		expect(row.author).toBe("Unknown");
		expect(row.status).toBeNull();
		expect(row.rating).toBeNull();
	});

	it("fills the description from the file only when no confirm step was shown (LESE-427)", () => {
		const withBlurb: BookPayload = { ...payload, description: "Collects Thor #1-4" };
		expect(buildImportedBookRow(withBlurb, {}, undefined, stamps).description).toBe(
			"Collects Thor #1-4",
		);
		expect(
			buildImportedBookRow(withBlurb, {}, makeOverrides({ description: "Mine" }), stamps)
				.description,
		).toBe("Mine");
		expect(
			buildImportedBookRow(withBlurb, {}, makeOverrides({ description: null }), stamps).description,
			"a description cleared on the confirm step stays cleared",
		).toBeNull();
		expect(buildImportedBookRow(payload, {}, undefined, stamps).description).toBeNull();
	});

	it("caps a file's description at what sync accepts", () => {
		const long: BookPayload = { ...payload, description: "x".repeat(30_000) };
		expect(buildImportedBookRow(long, {}, undefined, stamps).description).toHaveLength(20_000);
	});

	it("passes source attribution through untouched", () => {
		const row = buildImportedBookRow(
			payload,
			{ source: "url", sourceUrl: "https://example.test/a" },
			makeOverrides(),
			stamps,
		);
		expect(row.source).toBe("url");
		expect(row.sourceUrl).toBe("https://example.test/a");
	});

	it("stamps both revisions from the import time", () => {
		const row = buildImportedBookRow(payload, {}, undefined, stamps);
		expect(row.updatedAt).toBe(1000);
		expect(row.metadataUpdatedAt).toBe(1000);
	});
});

describe("buildImportedBookRow language precedence", () => {
	// Null for nearly every existing book, so the dictionary's book-language-first
	// lookup only works once imports actually populate it.
	it("falls back from the reader's correction to the service to the file", () => {
		const withLang: BookPayload = { ...payload, language: "de" };

		expect(
			buildImportedBookRow(withLang, { language: "fr" }, makeOverrides({ language: "es" }), stamps)
				.language,
		).toBe("es");

		expect(buildImportedBookRow(withLang, { language: "fr" }, undefined, stamps).language).toBe(
			"fr",
		);

		expect(buildImportedBookRow(withLang, {}, undefined, stamps).language).toBe("de");
	});

	it("keeps a region-qualified tag verbatim", () => {
		// Normalisation belongs to the lookup, not the writer: the edit sheet
		// should show what the source actually declared.
		const row = buildImportedBookRow({ ...payload, language: "en-GB" }, {}, undefined, stamps);
		expect(row.language).toBe("en-GB");
	});

	// The Add book page clears a field to null. That is a correction like any
	// other and must not fall back to what the file happened to declare.
	it("respects the reader deliberately clearing the language", () => {
		const row = buildImportedBookRow(
			{ ...payload, language: "de" },
			{ language: "fr" },
			makeOverrides({ language: null }),
			stamps,
		);
		expect(row.language).toBeNull();
	});

	it("is null when no source supplies one", () => {
		expect(buildImportedBookRow(payload, {}, undefined, stamps).language).toBeNull();
		expect(buildImportedBookRow(payload, {}, makeOverrides(), stamps).language).toBeNull();
	});

	it("caps an over-long value, which would otherwise 400 the whole sync push", () => {
		const row = buildImportedBookRow(
			{ ...payload, language: "x".repeat(80) },
			{},
			undefined,
			stamps,
		);
		expect(row.language).toHaveLength(35);
	});

	it("takes the file's series and stamps it with the import", () => {
		const row = buildImportedBookRow(
			{ ...payload, seriesName: "Foundation", seriesIndex: 2.5, seriesVolume: "1951" },
			{},
			makeOverrides(),
			stamps,
		);
		expect(row).toMatchObject({
			seriesName: "Foundation",
			seriesIndex: 2.5,
			seriesVolume: "1951",
			seriesUpdatedAt: 1000,
		});
	});

	it("leaves the series empty and unrevised for a file without one", () => {
		const row = buildImportedBookRow(payload, {}, undefined, stamps);
		expect(row).toMatchObject({
			seriesName: null,
			seriesIndex: null,
			seriesVolume: null,
			seriesUpdatedAt: 0,
		});
	});

	it("always stores the file's series as the hint, even when the Add book page was shown", () => {
		const fromFile = { ...payload, seriesName: "Foundation", seriesIndex: 2 };
		const row = buildImportedBookRow(fromFile, {}, makeOverrides(), stamps);
		expect(row).toMatchObject({ seriesName: "Foundation", seriesIndex: 2, seriesUpdatedAt: 1000 });
	});
});

describe("the storage place an imported book remembers", () => {
	const row = (sourceConnectorId?: string, sourcePath?: string) =>
		buildImportedBookRow(payload, { sourceConnectorId, sourcePath }, undefined, stamps);

	it("keeps the pair sync accepts", () => {
		expect(row("c0ffee01", "comics/1.cbz")).toMatchObject({
			sourceConnectorId: "c0ffee01",
			sourcePath: "comics/1.cbz",
		});
	});

	it("drops a path sync would refuse, and half a pair", () => {
		const none = { sourceConnectorId: null, sourcePath: null };
		expect(row("c0ffee01", "a".repeat(BOOK_SOURCE_PATH_MAX + 1))).toMatchObject(none);
		expect(row("c0ffee01")).toMatchObject(none);
		expect(row(undefined, "comics/1.cbz")).toMatchObject(none);
	});
});
