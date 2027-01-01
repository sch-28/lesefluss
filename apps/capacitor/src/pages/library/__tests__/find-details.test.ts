import { describe, expect, it } from "vitest";
import type { OpenLibraryMatch } from "@/services/open-library/client";
import {
	changedFields,
	cleanDescription,
	cleanTitle,
	foundDetails,
	isTickedByDefault,
	searchQueryOf,
} from "../find-details";

describe("cleanTitle", () => {
	it.each([
		["Morning_Star_(retail).epub", "Morning Star"],
		["Dune [v5.0]", "Dune"],
		["Catch-22", "Catch-22"],
		["Mr. Fox (A Novel)", "Mr. Fox (A Novel)"],
	])("%s → %s", (raw, clean) => expect(cleanTitle(raw)).toBe(clean));
});

describe("searchQueryOf", () => {
	it.each([
		["Morning Star - Pierce Brown.epub", "", "Morning Star Pierce Brown"],
		["War AND Peace", "Leo Tolstoy", "War and Peace Leo Tolstoy"],
		["Either/Or: A Fragment*~", "", "Either Or A Fragment"],
		["Catch-22", "J. Heller", "Catch-22 J Heller"],
		["Der Prozeß", "Franz Kafka", "Der Prozeß Franz Kafka"],
	])("%s, %s → %s", (title, author, query) =>
		expect(searchQueryOf(title, author)?.query).toBe(query));

	it("tries the title alone next, and asks nothing for too few letters", () => {
		expect(searchQueryOf("Dune", "Frank Herbert")?.fallback).toBe("Dune");
		expect(searchQueryOf("Dune", "")?.fallback).toBeNull();
		expect(searchQueryOf("It", "")).toBeNull();
		expect(searchQueryOf("It", "Stephen King")).toEqual({
			query: "It Stephen King",
			fallback: null,
		});
	});
});

const match = (over: Partial<OpenLibraryMatch> = {}): OpenLibraryMatch => ({
	workId: "OL1W",
	title: "The Trial",
	authors: ["Franz Kafka"],
	year: 1925,
	coverId: 1,
	edition: null,
	...over,
});

describe("foundDetails", () => {
	it("takes the edition in the book's own language", () => {
		const edition = { title: "Der Prozess", coverId: 2 };
		expect(foundDetails(match({ edition }), { title: "Der Prozess", author: "" })).toEqual({
			title: "Der Prozess",
			author: "Franz Kafka",
			coverId: 2,
		});
	});

	it("leaves out an edition that is another book", () => {
		const edition = { title: "Study guide for schools", coverId: 2 };
		expect(foundDetails(match({ edition }), { title: "The Trial", author: "" })).toMatchObject({
			title: "The Trial",
			coverId: 1,
		});
	});

	it("takes the author the book names, else the first", () => {
		const authors = ["Max Brod", "Franz Kafka"];
		const own = { title: "The Trial", author: "Kafka, Franz" };
		expect(foundDetails(match({ authors }), own).author).toBe("Franz Kafka");
		expect(foundDetails(match({ authors }), { ...own, author: "" }).author).toBe("Max Brod");
		expect(foundDetails(match({ authors: [] }), own).author).toBeNull();
	});
});

describe("cleanDescription", () => {
	it("keeps the text and drops markup, links and the notes under a rule", () => {
		const raw =
			"A **bold** tale of *one* [man][1] and [a door](https://x.example).\r\n\r\nSecond part, 2 * 3 * 4.\r\n\r\n----------\r\nAlso contained in:\r\n- [Works](https://y.example)\r\n\r\n[1]: https://z.example";
		expect(cleanDescription(raw)).toBe(
			"A bold tale of one man and a door.\n\nSecond part, 2 * 3 * 4.",
		);
	});
	it("cuts a list of contents, not a sentence that starts with Contains", () => {
		expect(cleanDescription("A tale.\n\nContains some fine prose.\n\nThe end.")).toBe(
			"A tale.\n\nContains some fine prose.\n\nThe end.",
		);
		expect(cleanDescription("A tale.\n\n**Contains:**\n- One\n- Two")).toBe("A tale.");
	});
	it.each([null, "", "  \r\n"])("is null for %j", (raw) =>
		expect(cleanDescription(raw)).toBeNull());
});

describe("what is offered and ticked", () => {
	const own = { title: "Dune", author: null, description: null, hasCover: true };
	const found = { title: "Dune", author: "Frank Herbert", coverId: 3, description: "Sand." };

	it("offers only what differs", () => {
		expect(changedFields(found, own)).toEqual(["author", "cover", "description"]);
		expect(
			changedFields(
				{ ...found, coverId: null },
				{ ...own, author: "Frank Herbert", description: "Sand." },
			),
		).toEqual([]);
	});

	it("ticks what the book lacks, and a title that is a file name", () => {
		expect(isTickedByDefault("author", own)).toBe(true);
		expect(isTickedByDefault("cover", own)).toBe(false);
		expect(isTickedByDefault("title", own)).toBe(false);
		expect(isTickedByDefault("title", { ...own, title: "dune_(retail).epub" })).toBe(true);
	});
});
