import { describe, expect, it } from "vitest";
import { parseBookXml } from "../utils/untrusted-xml";

const enc = new TextEncoder();
const parse = (xml: string) => () => parseBookXml(enc.encode(xml), new DOMParser());

describe("parseBookXml", () => {
	it("returns the root of well-formed XML", () => {
		expect(parse('<?xml version="1.0"?><book><p>Hi</p></book>')().localName).toBe("book");
	});

	it("refuses declarations, deep nesting and damaged files, each with its own code", () => {
		expect(parse('<!DOCTYPE b [<!ENTITY a "x">]><b>&a;</b>')).toThrow("IMPORT_UNSAFE_XML");
		expect(parse(`${"<d>".repeat(300)}${"</d>".repeat(300)}`)).toThrow("IMPORT_TOO_DEEP");
		expect(parse("<book><p>cut off")).toThrow("IMPORT_DAMAGED");
		expect(parse("<book></chapter>")).toThrow("IMPORT_DAMAGED");
	});
});
