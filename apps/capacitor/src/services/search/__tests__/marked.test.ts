import { describe, expect, it } from "vitest";
import { excerpt, likePattern, markMatches, normalizeQuery, QUERY_MAX } from "../marked";

describe("search marks", () => {
	it("escapes LIKE wildcards and the escape itself", () => {
		expect(likePattern("50%_a\\b")).toBe("%50\\%\\_a\\\\b%");
	});

	it("caps the query and trims it", () => {
		expect(normalizeQuery(`  ${"a".repeat(QUERY_MAX * 3)}`)).toHaveLength(QUERY_MAX - 2);
		expect(normalizeQuery(" dune ")).toBe("dune");
	});

	it("marks every hit, any case, with regex symbols taken literally", () => {
		expect(markMatches("Dune, dune (DUNE)", "dune").matches).toEqual([
			[0, 4],
			[6, 10],
			[12, 16],
		]);
		expect(markMatches("a.b axb [x]", "a.b").matches).toEqual([[0, 3]]);
		expect(markMatches("Ärger und ärger", "ärger").matches).toEqual([
			[0, 5],
			[10, 15],
		]);
	});

	it("starts a long text shortly before its first hit", () => {
		const text = `${"word ".repeat(30)}spice at last`;
		const cut = excerpt(text, "spice");
		expect(cut.text.startsWith("…")).toBe(true);
		const [start, end] = cut.matches[0] ?? [0, 0];
		expect(cut.text.slice(start, end)).toBe("spice");
		expect(start).toBeLessThanOrEqual(46);
		expect(excerpt("spice early", "spice").text).toBe("spice early");
	});
});
