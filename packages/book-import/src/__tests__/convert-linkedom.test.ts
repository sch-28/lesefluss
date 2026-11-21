// @vitest-environment node
import { DOMParser } from "linkedom";
import { describe, expect, it } from "vitest";
import { convertSection } from "../convert/convert";
import { createDeclaredStyleOf } from "../convert/declared-style";
import { parseSection, sanitizeSection, sectionBody } from "../convert/sanitize";

// The declared cascade must run on the server, where linkedom is the DOM.
describe("convertSection under linkedom", () => {
	it("converts class italics, small caps and verse indents without a browser", async () => {
		const source = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title>
<style>.it { font-style: italic } .sc { font-variant: small-caps } .i2 { margin-left: 2em }</style></head>
<body><h2>Title</h2><p>A <span class="it">quiet</span> <span class="sc">Rome</span>.</p>
<div class="verse"><p>One</p><p class="i2">Two</p></div></body></html>`;
		const parsed = parseSection(source, new DOMParser() as unknown as globalThis.DOMParser);
		await sanitizeSection(parsed, "/ch.xhtml", async () => null);
		const body = sectionBody(parsed.doc);
		if (!body) throw new Error("no body");
		const out = convertSection(body, createDeclaredStyleOf(parsed.doc), {
			sectionPath: "/ch.xhtml",
		});

		expect(out.text).toBe("Title\n\nA quiet Rome.\n\nOne\nTwo");
		expect(out.headings).toHaveLength(1);
		const slice = (type: string) =>
			out.marks.filter((m) => m.type === type).map((m) => out.text.slice(m.start, m.end));
		expect(slice("em")).toEqual(["quiet"]);
		expect(slice("smallCaps")).toEqual(["Rome"]);
		const verse = out.blocks[2];
		expect(verse.kind).toBe("verseGroup");
		if (verse.kind === "verseGroup")
			expect(verse.children?.[1]).toMatchObject({ kind: "verseLine", indent: 2 });
	});
});
