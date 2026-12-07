import { serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { block, markupOf, modelOf } from "../../dom/__tests__/fixture";
import { assertRenderInvariant } from "../../dom/render-invariant";
import { renderSection } from "../../dom/render-section";
import { SectionTextMap } from "../../dom/word-ranges";
import { webLinkAt } from "../../shell/rsvp-mode";
import { bareUrlLinks } from "../bare-urls";
import { buildBookModel, wordAtOrAfterChar } from "../book-model";

const text = [
	"See https://example.org/bare, then (https://bracket.example/p) and http://plain.example/x?y=1.",
	"Read https://example.com/docs here.",
	"Just https:// alone.",
	"Styled https://em.example/x and jump https://internal.example/y here.",
].join("\n\n");

const blocks = [];
for (let at = 0; at < text.length; ) {
	const gap = text.indexOf("\n\n", at);
	const end = gap < 0 ? text.length : gap;
	blocks.push(block("paragraph", { start: at, end }));
	at = end + 2;
}
const docsAt = text.indexOf("https://example.com/docs");
const bookLink = {
	type: "link",
	href: "https://example.com/docs",
	start: textOffset(docsAt),
	end: textOffset(docsAt + "https://example.com".length),
};
const range = (url: string) => {
	const at = text.indexOf(url);
	return { start: textOffset(at), end: textOffset(at + url.length) };
};
const emphasis = { type: "em", ...range("https://em.example/x") };
const internal = {
	type: "internalLink",
	target: textOffset(0),
	...range("https://internal.example/y"),
};
const markup = markupOf({ blocks, marks: [bookLink, emphasis, internal] });
const index = WordIndex.build(text);
const model = buildBookModel(text, serializeBookMarkup(markup), index);
const links = () =>
	model.markup.marks.map((m) => [m.type === "link" && m.href, text.slice(m.start, m.end)]);

describe("bare URLs in a book-format book", () => {
	it('links each bare URL, one after "(" too (LESE-382), without its brackets and trailing punctuation, and leaves a URL the book links alone', () => {
		expect(links()).toEqual([
			["https://example.com/docs", "https://example.com"],
			[false, "https://em.example/x"],
			[false, "https://internal.example/y"],
			["https://example.org/bare", "https://example.org/bare"],
			["https://bracket.example/p", "https://bracket.example/p"],
			["http://plain.example/x?y=1", "http://plain.example/x?y=1"],
			["https://em.example/x", "https://em.example/x"],
		]);
	});

	it('links a URL right after "[" or "<" like one after "(", the bracket left plain (LESE-383)', () => {
		const plain =
			"See [https://square.example/a] and <https://angle.example/b>, not xhttps://glued.example/c.";
		const found = bareUrlLinks(plain, []).map((m) => [
			m.type === "link" && m.href,
			plain.slice(m.start, m.end),
		]);
		expect(found).toEqual([
			["https://square.example/a", "https://square.example/a"],
			["https://angle.example/b", "https://angle.example/b"],
		]);
	});

	it("keeps every word index, its rendered text and the sections where the markup alone puts them", () => {
		const unlinked = modelOf(text, markup);
		expect([...model.wordChars]).toEqual([...unlinked.wordChars]);
		expect(model.sections.map((s) => [s.start, s.end, s.startWord, s.endWord])).toEqual(
			unlinked.sections.map((s) => [s.start, s.end, s.startWord, s.endWord]),
		);
		for (const section of model.sections) {
			const root = renderSection(model, section);
			document.body.append(root);
			const map = new SectionTextMap(model, section, root);
			for (let w = section.startWord; w < section.endWord; w++) {
				const range = map.wordRange(w);
				expect(map.wordAt(range?.startContainer as Node, range?.startOffset ?? -1)).toBe(w);
				expect(range?.toString().trim()).toBe(text.slice(index.charOf(w)).split(/\s/)[0]);
			}
			root.remove();
		}
	});

	it("renders the link over the exact canonical text, and RSVP opens it from its word", () => {
		const doc = document.implementation.createHTMLDocument();
		const root = renderSection(model, model.sections[0], {}, doc);
		assertRenderInvariant(root, text, model.sections[0]);
		const hrefs = [...root.querySelectorAll("a.lf-link")].map((a) => a.getAttribute("href"));
		expect(hrefs).toEqual([
			"https://example.org/bare",
			"https://bracket.example/p",
			"http://plain.example/x?y=1",
			"https://example.com/docs",
			"https://em.example/x",
			null,
		]);
		const bareWord = wordAtOrAfterChar(model.wordChars, text.indexOf("https://example.org"));
		expect(webLinkAt(model, bareWord)).toBe("https://example.org/bare");
		expect(webLinkAt(model, bareWord - 1)).toBeUndefined();
		const bracketWord = wordAtOrAfterChar(model.wordChars, text.indexOf("(https://bracket"));
		expect(webLinkAt(model, bracketWord)).toBe("https://bracket.example/p");
		expect(webLinkAt(model, bracketWord - 1)).toBeUndefined();
		expect(webLinkAt(model, bracketWord + 1)).toBeUndefined();
	});

	it("leaves the word before a book link that starts at its space unlinked (LESE-382)", () => {
		const plain = "foo bar baz.";
		const link = {
			type: "link",
			href: "https://x.example/b",
			start: textOffset(3),
			end: textOffset(7),
		};
		const linked = buildBookModel(
			plain,
			serializeBookMarkup(
				markupOf({ blocks: [block("paragraph", { start: 0, end: plain.length })], marks: [link] }),
			),
			WordIndex.build(plain),
		);
		expect([0, 1, 2].map((w) => webLinkAt(linked, w))).toEqual([
			undefined,
			"https://x.example/b",
			undefined,
		]);
	});
});
