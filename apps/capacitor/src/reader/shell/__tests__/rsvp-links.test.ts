import { textOffset } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import type { BookModel } from "../../model/book-model";
import { webLinkAt } from "../rsvp-mode";

const text = "see example dot com and #notes here";
const model = {
	text,
	wordChars: Int32Array.from([0, 4, 12, 16, 20, 24, 31]),
	markup: {
		marks: [
			{ type: "em", start: textOffset(0), end: textOffset(3) },
			{ type: "link", href: "https://example.com/", start: textOffset(4), end: textOffset(19) },
			{ type: "internalLink", target: textOffset(0), start: textOffset(24), end: textOffset(30) },
		],
	},
} as unknown as BookModel;

describe("webLinkAt", () => {
	it("finds the web link over each of its words", () => {
		expect(webLinkAt(model, 1)).toBe("https://example.com/");
		expect(webLinkAt(model, 3)).toBe("https://example.com/");
	});

	it("leaves plain words and in-book links alone", () => {
		expect(webLinkAt(model, 0)).toBeUndefined();
		expect(webLinkAt(model, 4)).toBeUndefined();
		expect(webLinkAt(model, 5)).toBeUndefined();
	});
});
