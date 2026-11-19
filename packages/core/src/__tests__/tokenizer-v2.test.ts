import { describe, expect, it } from "vitest";
import { buildWordIndex } from "../engine";
import { tokenizerVersionOf } from "../tokenizer";
import { WordIndex } from "../word-index";
import { entriesHash, goldenCorpus } from "./tokenizer-corpus";

const v2 = (content: string) => buildWordIndex(content, 2).map((e) => e.word);

describe("tokenizer v1 stays frozen", () => {
	// Captured from the v1 tokenizer before v2 existed; any change re-numbers
	// every stored position in every v1 book.
	it("matches the golden word stream on the mixed-script corpus", () => {
		const corpus = goldenCorpus();
		expect(entriesHash(buildWordIndex(corpus))).toBe("6301b8c8:6948");
		expect(entriesHash(buildWordIndex(corpus, 1))).toBe("6301b8c8:6948");
		expect(entriesHash(buildWordIndex(goldenCorpus(2000)))).toBe("745b2a8c:228");
		expect(entriesHash(buildWordIndex(goldenCorpus(500)))).toBe("8c488964:61");
	});

	it("serializes the same WordIndex blob", () => {
		const blob = WordIndex.build(goldenCorpus()).serialize();
		expect(entriesHash([{ word: JSON.stringify(blob), byteOffset: 0 }])).toBe("777773c4:1");
	});
});

describe("tokenizer v2 stays frozen", () => {
	// Every client that advertises tokenizer:v2 counts v2 books this way; a
	// change here needs a v3, not an edit.
	it("matches the golden word stream on the mixed-script corpus", () => {
		expect(entriesHash(buildWordIndex(goldenCorpus(), 2))).toBe("a0d369b1:10012");
	});
});

describe("tokenizer v2", () => {
	it.each([
		["Ethiopic", "ሰላም ዓለም", ["ሰላም", "ዓለም"]],
		["Tibetan", "བཀྲ་ཤིས", ["བཀྲ་ཤིས"]],
		["Khmer", "សួស្តី ពិភពលោក", ["សួស្តី", "ពិភពលោក"]],
		["Myanmar", "မင်္ဂလာပါ", ["မင်္ဂလာပါ"]],
		["Syriac", "ܫܠܡܐ", ["ܫܠܡܐ"]],
		["Thaana", "ދިވެހި", ["ދިވެހި"]],
		["Mongolian", "ᠮᠣᠩᠭᠣᠯ", ["ᠮᠣᠩᠭᠣᠯ"]],
		["Cherokee", "ᏣᎳᎩ", ["ᏣᎳᎩ"]],
		["Bopomofo", "ㄅㄆㄇ", ["ㄅㄆㄇ"]],
		["Javanese", "ꦗꦮ", ["ꦗꦮ"]],
		["Glagolitic", "ⰀⰁ", ["ⰀⰁ"]],
		["Cyrillic Ext-B", "ꙮ Ꙁ", ["ꙮ", "Ꙁ"]],
		["Georgian Mtavruli", "ᲐᲑ", ["ᲐᲑ"]],
		["Latin Ext-D", "ꞵ", ["ꞵ"]],
		["ligatures", "ﬀ ﬓ", ["ﬀ", "ﬓ"]],
	])("keeps %s words", (_script, text, words) => {
		expect(v2(text)).toEqual(words);
	});

	it("keeps ZWJ emoji sequences and Persian ZWNJ words whole", () => {
		expect(v2("👨\u200d👩\u200d👧 ok")).toEqual(["👨\u200d👩\u200d👧", "ok"]);
		expect(v2("می\u200cخواهم")).toEqual(["می\u200cخواهم"]);
	});

	it("does not join an ideograph to its neighbour with a hyphen", () => {
		expect(v2("日-本")).toEqual(["日", "-", "本"]);
		expect(v2("東京-Tower a-日")).toEqual(["東", "京", "-", "Tower", "a", "-", "日"]);
		expect(v2("foo-bar")).toEqual(["foo-bar"]);
	});

	it("keeps Cyrillic and Greek words that v1 drops", () => {
		expect(v2("Привет, мир! Ελλάδα είναι")).toEqual(["Привет,", "мир!", "Ελλάδα", "είναι"]);
		expect(buildWordIndex("Привет, мир!").map((e) => e.word)).toEqual([]);
	});

	it("keeps Hebrew, Arabic and Hangul words", () => {
		expect(v2("שלום עולם مرحبا 안녕하세요")).toEqual(["שלום", "עולם", "مرحبا", "안녕하세요"]);
	});

	it("makes every CJK ideograph its own word, punctuation attached", () => {
		expect(v2("日本語。")).toEqual(["日", "本", "語。"]);
		expect(v2("「東京」")).toEqual(["「東", "京」"]);
		expect(v2("漢字，漢字")).toEqual(["漢", "字，", "漢", "字"]);
		expect(v2("𠀋𠀋")).toEqual(["𠀋", "𠀋"]);
	});

	it("starts a new word for a letter right after an ideograph", () => {
		expect(v2("東京Tower")).toEqual(["東", "京", "Tower"]);
		expect(v2("東京です")).toEqual(["東", "京", "で", "す"]);
	});

	it("makes every kana its own word, voicing and long-vowel marks attached", () => {
		expect(v2("日本語です。大きい")).toEqual(["日", "本", "語", "で", "す。", "大", "き", "い"]);
		expect(v2("カタカナーです")).toEqual(["カ", "タ", "カ", "ナー", "で", "す"]);
		expect(v2("か\u3099ぎ")).toEqual(["か\u3099", "ぎ"]);
		expect(v2("ﾊﾟﾝ")).toEqual(["ﾊﾟ", "ﾝ"]);
	});

	it("attaches an opening bracket or quote to the word after it", () => {
		expect(v2("東京「大阪」へ")).toEqual(["東", "京", "「大", "阪」", "へ"]);
		expect(v2("中文，标点。「引用」")).toEqual(["中", "文，", "标", "点。", "「引", "用」"]);
		expect(v2("語。『東』")).toEqual(["語。", "『東』"]);
		expect(v2("ひらがなカタカナ漢字")).toEqual([
			"ひ",
			"ら",
			"が",
			"な",
			"カ",
			"タ",
			"カ",
			"ナ",
			"漢",
			"字",
		]);
		expect(v2("東京（とうきょう）")).toEqual(["東", "京", "（と", "う", "き", "ょ", "う）"]);
		expect(v2("《三体》是〈书〉【注】")).toEqual(["《三", "体》", "是", "〈书〉", "【注】"]);
		expect(v2("“東”‘京’")).toEqual(["“東”", "‘京’"]);
		expect(v2("「『東』」")).toEqual(["「『東』」"]);
	});

	it("keeps an opening mark inside a Latin word and a German closing quote on its word", () => {
		expect(v2("f(x) x(“y”) 東(x)")).toEqual(["f(x)", "x(“y”)", "東", "(x)"]);
		expect(v2("„Hallo“ sagte er. Hallo!“ Sie")).toEqual([
			"„Hallo“",
			"sagte",
			"er.",
			"Hallo!“",
			"Sie",
		]);
		expect(v2("a (b) [c] {d}")).toEqual(["a", "(b)", "[c]", "{d}"]);
	});

	it("keeps Thai one word per space-separated run", () => {
		expect(v2("สวัสดีครับ ภาษาไทย")).toEqual(["สวัสดีครับ", "ภาษาไทย"]);
	});

	it("records the source byte offset of each split ideograph", () => {
		const entries = buildWordIndex("a 日本", 2);
		expect(entries.map((e) => e.byteOffset)).toEqual([0, 2, 5]);
	});

	it("keeps symbol-only tokens as words", () => {
		expect(v2("§ 3 € 5 & → ∑ ± © 😀 👍🏽 # %")).toEqual([
			"§",
			"3",
			"€",
			"5",
			"&",
			"→",
			"∑",
			"±",
			"©",
			"😀",
			"👍🏽",
			"#",
			"%",
		]);
	});

	it("still drops punctuation-only tokens and scene breaks", () => {
		expect(v2("one * * * two *** ! ? , . ;")).toEqual(["one", "two"]);
	});

	it("keeps spelling verbatim instead of folding to ASCII", () => {
		expect(v2("ﬁne “quoted” Łódź")).toEqual(["ﬁne", "“quoted”", "Łódź"]);
		expect(buildWordIndex("ﬁne Łódź").map((e) => e.word)).toEqual(["fine", "Lód"]);
	});

	it("shares v1's boundary rules for dashes, ellipses, invisible chars and paragraphs", () => {
		expect(v2("мир—дом мир-дом мир… тест­овый слово")).toEqual([
			"мир",
			"-",
			"дом",
			"мир-дом",
			"мир...",
			"тестовый",
			"слово",
		]);
		const entries = buildWordIndex("один\n\nдва", 2);
		expect(entries.map((e) => Boolean(e.breakBefore))).toEqual([false, true]);
	});

	it("builds a WordIndex whose words read back from the content", () => {
		const wi = WordIndex.build("Привет 日本", 2);
		expect(wi.wordCount).toBe(3);
		const back = WordIndex.deserialize(wi.serialize(), "Привет 日本");
		expect(back.listEntries().map((e) => e.word)).toEqual(["Привет", "日", "本"]);
	});
});

describe("tokenizerVersionOf", () => {
	it("reads a missing or unknown stored version as v1", () => {
		expect(tokenizerVersionOf(2)).toBe(2);
		expect(tokenizerVersionOf(1)).toBe(1);
		expect(tokenizerVersionOf(null)).toBe(1);
		expect(tokenizerVersionOf(undefined)).toBe(1);
		expect(tokenizerVersionOf(0)).toBe(1);
		expect(tokenizerVersionOf(3)).toBe(1);
	});
});
