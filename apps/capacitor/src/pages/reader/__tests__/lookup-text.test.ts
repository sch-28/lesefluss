import { describe, expect, it } from "vitest";
import { lookupText, translateUrl, webSearchUrl, wordCount } from "../lookup-text";

describe("lookupText", () => {
	it("keeps a phrase's inner spaces and apostrophes, drops the punctuation around it", () => {
		expect(lookupText("“in spite of,”")).toBe("in spite of");
		expect(lookupText("  don't\n  stop ")).toBe("don't stop");
		expect(lookupText("(Gandalf).")).toBe("Gandalf");
		expect(lookupText(" * * * ")).toBe("* * *");
	});

	it("counts words", () => {
		expect(wordCount("")).toBe(0);
		expect(wordCount("in spite of")).toBe(3);
	});
});

describe("selection action links", () => {
	it("translates the whole text into the given language", () => {
		const url = new URL(translateUrl("la belle époque", "de"));
		expect(url.origin).toBe("https://translate.google.com");
		expect(url.searchParams.get("sl")).toBe("auto");
		expect(url.searchParams.get("tl")).toBe("de");
		expect(url.searchParams.get("text")).toBe("la belle époque");
	});

	it("searches the web for the text", () => {
		expect(webSearchUrl("a & b")).toBe("https://duckduckgo.com/?q=a%20%26%20b");
	});
});
