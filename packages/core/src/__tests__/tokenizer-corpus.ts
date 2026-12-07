import type { WordEntry } from "../engine";

const PIECES = [
	"the",
	"Wort",
	"naïve",
	"Æsir",
	"straße",
	"œuvre",
	"ﬁne",
	"ﬂow",
	"Łódź",
	"Ærø",
	"word-word",
	"-",
	"--",
	"—",
	"–",
	"‐",
	"‑",
	"−",
	"...",
	"…",
	"....",
	"a...b",
	"“quoted”",
	"‘single’",
	"«guillemets»",
	"(paren)",
	"[bracket]",
	"{brace}",
	"привет",
	"мир",
	"Ελλάδα",
	"日本語",
	"漢字。",
	"「東京」",
	"한국어",
	"שלום",
	"مرحبا",
	"😀",
	"👍🏽",
	"€5",
	"$10",
	"§3",
	"100%",
	"&",
	"#tag",
	"@user",
	"→",
	"∑",
	"±",
	"©",
	"°C",
	"***",
	"* * *",
	"!!",
	"?",
	",",
	".",
	";",
	":",
	"'",
	'"',
	"x²",
	"½",
	"№",
	"™",
	"­",
	"​",
	"﻿",
	" ",
	" ",
	"　",
	"ｆｕｌｌ",
	"，",
	"１２",
	"\t",
	"\r",
	"\x07",
	"\x7f",
	"\u0085",
	"é",
	"ä̈",
];
const SEPARATORS = [" ", " ", " ", " ", "\n", "\n\n", "\n\n\n", "", "\t", " \n "];

/** Symbols v2 first missed (LESE-221), for its golden check only: v1's corpus stays as captured. */
export const V2_SYMBOL_PIECES = ["`", "a`b`", "¸", "฿", "￥", "＄", "〒", "⺀", "𝄞", "␀", "䷀", "�"];

/** Lone surrogates (LESE-222.7), which storage turns into U+FFFD. */
export const LONE_SURROGATE_PIECES = ["\ud800", "a\udc00b", "\udbff\udbff", "x\ud83d"];

/** Deterministic mixed-script corpus for golden tokenizer checks. */
export function goldenCorpus(length = 60000, extraPieces: readonly string[] = []): string {
	const pieces = [...PIECES, ...extraPieces];
	let seed = 0x9e3779b9;
	const next = () => {
		seed ^= seed << 13;
		seed ^= seed >>> 17;
		seed ^= seed << 5;
		return (seed >>> 0) / 0x100000000;
	};
	let out = "﻿";
	while (out.length < length) {
		out += pieces[Math.floor(next() * pieces.length)];
		out += SEPARATORS[Math.floor(next() * SEPARATORS.length)];
	}
	return out;
}

/** FNV-1a over the entries' JSON, so a golden value pins every word, offset and break. */
export function entriesHash(entries: readonly WordEntry[]): string {
	const json = JSON.stringify(entries);
	let h = 0x811c9dc5;
	for (let i = 0; i < json.length; i++) {
		h ^= json.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return `${(h >>> 0).toString(16)}:${entries.length}`;
}
