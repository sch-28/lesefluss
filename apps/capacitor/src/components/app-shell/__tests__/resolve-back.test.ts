import { describe, expect, it } from "vitest";
import { bookDetailHref } from "../../../pages/library/book-actions/use-book-actions";
import { resolveBack } from "../resolve-back";

describe("resolveBack", () => {
	it.each([
		["/tabs/library", "", true, { kind: "exit" }],
		["/tabs/library/", "", true, { kind: "exit" }],
		["/", "", false, { kind: "exit" }],
		["/tabs/library", "?f=abc", true, { kind: "exit" }],
		["/tabs/library", "?collection=c1", true, { kind: "back" }],
		["/tabs/library", "?collection=c1", false, { kind: "replace", to: "/tabs/library" }],
		["/tabs/library", "?shelf=s1", true, { kind: "back" }],
		["/tabs/stats", "", true, { kind: "replace", to: "/tabs/library" }],
		["/tabs/stats", "?tab=sessions", true, { kind: "replace", to: "/tabs/stats" }],
		["/tabs/stats", "?tab=speed", false, { kind: "replace", to: "/tabs/stats" }],
		["/tabs/stats", "?tab=sessions&book=b1&from=book", true, { kind: "back" }],
		[
			"/tabs/stats",
			"?tab=sessions&book=b1&from=book",
			false,
			{ kind: "replace", to: "/tabs/library/book/b1" },
		],
		["/tabs/stats", "?tab=sessions&book=b1", true, { kind: "replace", to: "/tabs/stats" }],
		["/tabs/explore", "", true, { kind: "replace", to: "/tabs/library" }],
		["/tabs/social", "", false, { kind: "replace", to: "/tabs/library" }],
		["/tabs/settings", "", true, { kind: "replace", to: "/tabs/library" }],
		["/tabs/settings/licenses", "", true, { kind: "back" }],
		["/tabs/settings/licenses", "", false, { kind: "replace", to: "/tabs/settings" }],
		["/tabs/library/book/b1", "", false, { kind: "replace", to: "/tabs/library" }],
		["/tabs/social/inbox", "", false, { kind: "replace", to: "/tabs/social" }],
		["/tabs/reader/b1", "", true, { kind: "back" }],
		["/tabs/reader/b1", "", false, { kind: "replace", to: "/tabs/library" }],
		["/onboarding", "", false, { kind: "exit" }],
		["/tabs/explore", "?q=dune", true, { kind: "back" }],
		["/tabs/explore", "?q=dune", false, { kind: "replace", to: "/tabs/explore" }],
		["/tabs/explore", "?genre=fantasy", false, { kind: "replace", to: "/tabs/explore" }],
		["/tabs/explore", "?tags=sea,war", true, { kind: "back" }],
		["/tabs/explore", "?source=standard_ebooks", false, { kind: "replace", to: "/tabs/explore" }],
		["/tabs/explore", "?scope=catalog", true, { kind: "back" }],
		["/tabs/explore", "?view=list", true, { kind: "replace", to: "/tabs/library" }],
		["/tabs/explore/tags", "", false, { kind: "replace", to: "/tabs/explore" }],
		["/tabs/social/buddy-read/r1", "", false, { kind: "replace", to: "/tabs/social/buddy-reads" }],
		["/speed-test", "", false, { kind: "replace", to: "/tabs/stats?tab=speed" }],
		[
			"/tabs/library/collections/c1/add",
			"",
			false,
			{ kind: "replace", to: "/tabs/library?collection=c1" },
		],
		["/tabs/library/book/b1/edit", "", false, { kind: "replace", to: "/tabs/library/book/b1" }],
		[
			"/tabs/library/book/b1",
			"?collection=c1",
			false,
			{ kind: "replace", to: "/tabs/library?collection=c1" },
		],
		["/tabs/library/book/b1", "?collection=c1", true, { kind: "back" }],
		["/tabs/library/book/b1", "", false, { kind: "replace", to: "/tabs/library" }],
	] as const)("%s%s (history: %s)", (pathname, search, canGoBack, expected) => {
		expect(resolveBack(pathname, search, canGoBack)).toEqual(expected);
	});
});

describe("bookDetailHref (LESE-350)", () => {
	it.each([
		["/tabs/library", "?collection=c1", "/tabs/library/book/b1?collection=c1"],
		["/tabs/library/collections/c1", "", "/tabs/library/book/b1?collection=c1"],
		["/tabs/library/", "?collection=c1", "/tabs/library/book/b1?collection=c1"],
		["/tabs/library/collections/new", "", "/tabs/library/book/b1"],
		["/tabs/library/collections/%E0%A4%A", "", "/tabs/library/book/b1?collection=%25E0%25A4%25A"],
		["/tabs/library", "?shelf=reading", "/tabs/library/book/b1"],
		["/tabs/library", "", "/tabs/library/book/b1"],
		["/tabs/explore", "?collection=c1", "/tabs/library/book/b1"],
	])("from %s%s", (pathname, searchStr, expected) => {
		expect(bookDetailHref("b1", { pathname, searchStr })).toBe(expected);
	});
});
