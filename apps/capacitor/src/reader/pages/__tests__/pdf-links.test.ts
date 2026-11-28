// @vitest-environment node
import { describe, expect, it } from "vitest";
import { linksOfPage, MAX_LINKS_PER_PAGE, webLinkOf } from "../pdf-links";

describe("webLinkOf", () => {
	it("keeps http and https addresses", () => {
		expect(webLinkOf("https://example.org/a?b=1#c")).toBe("https://example.org/a?b=1#c");
		expect(webLinkOf("http://example.org")).toBe("http://example.org/");
	});

	it.each([
		"javascript:alert(1)",
		"JavaScript:alert(1)",
		"file:///etc/passwd",
		"intent://scan/#Intent;scheme=zxing;end",
		"data:text/html,<script>alert(1)</script>",
		"lesefluss://book/1",
		"mailto:a@example.org",
		"vbscript:msgbox",
		"//example.org",
		"not a url",
	])("refuses %s", (raw) => {
		expect(webLinkOf(raw)).toBeNull();
	});

	it("refuses a user name or password before the host", () => {
		expect(webLinkOf("https://bank.example@evil.example/")).toBeNull();
		expect(webLinkOf("https://u:p@example.org/")).toBeNull();
	});

	it("refuses what is not a string, and over-long addresses", () => {
		expect(webLinkOf(undefined)).toBeNull();
		expect(webLinkOf({ href: "https://example.org" })).toBeNull();
		expect(webLinkOf(`https://example.org/${"a".repeat(3000)}`)).toBeNull();
	});
});

/** A 100 x 200 page whose PDF y axis points up, as pdf.js's scale-1 viewport flips it. */
function pageWith(annotations: unknown[]) {
	return {
		getAnnotations: async () => annotations,
		getViewport: () => ({
			width: 100,
			height: 200,
			convertToViewportPoint: (x: number, y: number) => [x, 200 - y],
		}),
	} as never;
}

const doc = {
	numPages: 10,
	getDestination: async (name: string) =>
		name === "ch2" ? [{ num: 5, gen: 0 }, { name: "XYZ" }] : null,
	getPageIndex: async (ref: { num: number }) => {
		if (ref.num === 5) return 3;
		if (ref.num === 99) return 50;
		throw new Error("bad ref");
	},
} as never;

const link = (extra: object, rect = [10, 180, 60, 190]) => ({ subtype: "Link", rect, ...extra });

describe("linksOfPage", () => {
	it("turns a web link's rect into page fractions from the top left", async () => {
		const links = await linksOfPage(pageWith([link({ url: "https://example.org" })]), doc);
		expect(links).toHaveLength(1);
		expect(links[0]?.target).toEqual({ kind: "web", url: "https://example.org/" });
		const rect = links[0]?.rect;
		expect(rect?.x).toBeCloseTo(0.1);
		expect(rect?.y).toBeCloseTo(0.05);
		expect(rect?.width).toBeCloseTo(0.5);
		expect(rect?.height).toBeCloseTo(0.05);
	});

	it("resolves a named and an explicit destination to a page of the book", async () => {
		const links = await linksOfPage(
			pageWith([link({ dest: "ch2" }), link({ dest: [{ num: 5, gen: 0 }, { name: "Fit" }] })]),
			doc,
		);
		expect(links.map((l) => l.target)).toEqual([
			{ kind: "page", page: 3 },
			{ kind: "page", page: 3 },
		]);
	});

	it("leaves out unsafe, unresolved, out-of-range and non-link annotations", async () => {
		const links = await linksOfPage(
			pageWith([
				link({ url: "javascript:alert(1)" }),
				link({ unsafeUrl: "file:///x", action: "Launch" }),
				link({ dest: "missing" }),
				link({ dest: [{ num: 99, gen: 0 }] }),
				link({ dest: [{ num: 7, gen: 0 }] }),
				{ subtype: "Text", rect: [0, 0, 10, 10], url: "https://example.org" },
				link({ url: "https://example.org" }, [Number.NaN, 0, 1, 1]),
				link({ url: "https://example.org" }, [500, 500, 600, 600]),
			]),
			doc,
		);
		expect(links).toEqual([]);
	});

	it("keeps at most the cap of links on one page", async () => {
		const many = Array.from({ length: MAX_LINKS_PER_PAGE + 50 }, () =>
			link({ url: "https://example.org" }),
		);
		expect(await linksOfPage(pageWith(many), doc)).toHaveLength(MAX_LINKS_PER_PAGE);
	});
});
