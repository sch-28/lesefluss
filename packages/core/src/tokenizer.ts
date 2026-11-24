/**
 * Word tokenizer. v1 mirrors the rsvpnano firmware
 * (apps/rsvpnano/src/storage/StorageManager.cpp::appendTokenizedLineWords +
 * appendDisplayApproximation); v2 is the script-aware successor, see
 * {@link TokenizerVersion}.
 *
 * v1 mirrors the firmware's effective tokenization, not its Latin8 byte layer:
 * per codepoint, what ASCII/Latin-1 replacement the device emits, and which
 * boundary / hyphen / ellipsis rule applies to the normalized stream.
 *
 * Codepoints the device cannot represent (CJK, Cyrillic, Greek, emoji, …) get
 * dropped on both sides in v1 so the word stream stays aligned over BLE
 * position sync.
 */

import type { WordEntry } from "./engine";
import { utf8ByteLengthOfCodePoint } from "./utf8";

/** Single dispatch table for every non-ASCII codepoint we recognize. */
const CP_FOLD = buildFoldTable();

function buildFoldTable(): Map<number, string> {
	const m = new Map<number, string>();

	const setMany = (cps: readonly number[], value: string) => {
		for (const cp of cps) m.set(cp, value);
	};

	// Drops: soft hyphen + zero-width + BOM.
	setMany([0x00ad, 0xfeff], "");
	for (let cp = 0x200b; cp <= 0x200f; cp++) m.set(cp, "");

	// Unicode whitespace → single space (boundary).
	setMany([0x00a0, 0x1680, 0x180e, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000], " ");
	for (let cp = 0x2000; cp <= 0x200a; cp++) m.set(cp, " ");

	// Smart quotes.
	setMany([0x2018, 0x2019, 0x201a, 0x201b, 0x2032, 0x2035, 0x2039, 0x203a], "'");
	setMany([0x201c, 0x201d, 0x201e, 0x201f, 0x2033, 0x2036, 0x300c, 0x300d, 0x300e, 0x300f], '"');

	// Hyphen variants.
	setMany([0x2010, 0x2011, 0x2212], "-");
	// Spaced dashes (em/en/horiz-bar/figure-dash/hyphen-bullet): turn into ` - `
	// so the tokenizer emits a standalone hyphen between surrounding words.
	setMany([0x2012, 0x2013, 0x2014, 0x2015, 0x2043], " - ");

	// Ellipsis.
	m.set(0x2026, "...");

	// Brackets / parens / braces / angles.
	setMany([0x207d, 0x208d, 0x2768, 0x276a, 0xff08], "(");
	setMany([0x207e, 0x208e, 0x2769, 0x276b, 0xff09], ")");
	setMany([0x2045, 0x2308, 0x230a, 0x3010, 0x3014, 0x3016, 0x3018, 0x301a, 0xff3b], "[");
	setMany([0x2046, 0x2309, 0x230b, 0x3011, 0x3015, 0x3017, 0x3019, 0x301b, 0xff3d], "]");
	setMany([0x2774, 0x2776, 0xff5b], "{");
	setMany([0x2775, 0x2777, 0xff5d], "}");
	setMany([0x2329, 0x27e8, 0x3008, 0x300a], "<");
	setMany([0x232a, 0x27e9, 0x3009, 0x300b], ">");

	// Bullets.
	setMany([0x2022, 0x2219, 0x00b7], "*");

	// Latin-1 supplement punctuation / symbols.
	const latin1Folds: Record<number, string> = {
		161: "!",
		162: "c",
		163: "GBP",
		164: "$",
		165: "Y",
		166: "|",
		167: "S",
		168: '"',
		169: "(c)",
		170: "a",
		171: '"',
		172: "!",
		174: "(r)",
		175: "-",
		176: "deg",
		177: "+/-",
		178: "2",
		179: "3",
		180: "'",
		181: "u",
		182: "P",
		184: ",",
		185: "1",
		186: "o",
		187: '"',
		188: "1/4",
		189: "1/2",
		190: "3/4",
		191: "?",
		215: "x",
		247: "/",
		8482: "TM",
	};
	for (const [cp, v] of Object.entries(latin1Folds)) m.set(Number(cp), v);

	// Latin Extended-A folds (mirrors firmware appendDisplayApproximation).
	const extA: Record<number, string> = {
		256: "A",
		258: "A",
		257: "a",
		259: "a",
		264: "C",
		266: "C",
		268: "C",
		265: "c",
		267: "c",
		269: "c",
		270: "D",
		272: "D",
		271: "d",
		273: "d",
		274: "E",
		276: "E",
		278: "E",
		282: "E",
		275: "e",
		277: "e",
		279: "e",
		283: "e",
		284: "G",
		286: "G",
		288: "G",
		290: "G",
		285: "g",
		287: "g",
		289: "g",
		291: "g",
		292: "H",
		294: "H",
		293: "h",
		295: "h",
		296: "I",
		298: "I",
		300: "I",
		302: "I",
		304: "I",
		297: "i",
		299: "i",
		301: "i",
		303: "i",
		305: "i",
		308: "J",
		309: "j",
		310: "K",
		311: "k",
		313: "L",
		315: "L",
		317: "L",
		319: "L",
		314: "l",
		316: "l",
		318: "l",
		320: "l",
		321: "L",
		322: "l",
		325: "N",
		327: "N",
		326: "n",
		328: "n",
		332: "O",
		334: "O",
		336: "O",
		333: "o",
		335: "o",
		337: "o",
		338: "OE",
		339: "oe",
		340: "R",
		342: "R",
		344: "R",
		341: "r",
		343: "r",
		345: "r",
		348: "S",
		350: "S",
		352: "S",
		349: "s",
		351: "s",
		353: "s",
		354: "T",
		356: "T",
		358: "T",
		355: "t",
		357: "t",
		359: "t",
		360: "U",
		362: "U",
		364: "U",
		366: "U",
		368: "U",
		370: "U",
		361: "u",
		363: "u",
		365: "u",
		367: "u",
		369: "u",
		371: "u",
		372: "W",
		373: "w",
		374: "Y",
		376: "Y",
		375: "y",
		381: "Z",
		382: "z",
		482: "AE",
		508: "AE",
		483: "ae",
		509: "ae",
	};
	for (const [cp, v] of Object.entries(extA)) m.set(Number(cp), v);

	// Ligatures.
	const ligatures: Record<number, string> = {
		64256: "ff",
		64257: "fi",
		64258: "fl",
		64259: "ffi",
		64260: "ffl",
		64261: "st",
		64262: "st",
	};
	for (const [cp, v] of Object.entries(ligatures)) m.set(Number(cp), v);

	// Fullwidth punctuation.
	const fullwidthPunct: Record<number, string> = {
		65292: ",",
		65294: ".",
		65306: ":",
		65307: ";",
		65281: "!",
		65311: "?",
	};
	for (const [cp, v] of Object.entries(fullwidthPunct)) m.set(Number(cp), v);

	return m;
}

function isLatin1Letter(cp: number): boolean {
	if (cp < 0xc0 || cp > 0xff) return false;
	return cp !== 0xd7 && cp !== 0xf7;
}

/** A word as tokenizer v1 spells it: `approximate` of each character. */
export function v1Spelling(word: string): string {
	let out = "";
	for (const ch of word) out += approximate(ch.codePointAt(0) ?? 0);
	return out;
}

/**
 * Returns the normalized replacement string for a codepoint.
 * Empty string = drop (unmappable codepoint or explicit-drop char).
 */
export function approximate(cp: number): string {
	// Hot path: ASCII printable.
	if (cp >= 0x20 && cp <= 0x7e) return String.fromCharCode(cp);

	// ASCII whitespace controls. Pass through so the state machine sees
	// boundaries and can count newlines for breakBefore.
	if (cp === 0x09 || cp === 0x0a || cp === 0x0b || cp === 0x0c || cp === 0x0d) {
		return String.fromCharCode(cp);
	}

	const folded = CP_FOLD.get(cp);
	if (folded !== undefined) return folded;

	// Latin-1 supplement letters: kept verbatim as single chars.
	if (isLatin1Letter(cp)) return String.fromCharCode(cp);

	// Fullwidth ASCII range fallback (those not explicit in the table).
	if (cp >= 0xff01 && cp <= 0xff5e) return String.fromCharCode(cp - 0xfee0);

	return "";
}

// ─── Char classification on the normalized stream ───────────────────────────

function isAsciiLetter(v: number): boolean {
	return (v >= 0x41 && v <= 0x5a) || (v >= 0x61 && v <= 0x7a);
}

function isAsciiDigit(v: number): boolean {
	return v >= 0x30 && v <= 0x39;
}

function isWordCharV1(c: string): boolean {
	const v = c.charCodeAt(0);
	return isAsciiLetter(v) || isAsciiDigit(v) || isLatin1Letter(v);
}

function isEllipsisToken(token: string): boolean {
	if (token.length < 3) return false;
	for (let i = 0; i < token.length; i++) if (token[i] !== ".") return false;
	return true;
}

function isHyphenToken(token: string): boolean {
	if (token.length === 0) return false;
	for (let i = 0; i < token.length; i++) if (token[i] !== "-") return false;
	return true;
}

// Explicit codepoint ranges rather than `\p{L}` or `Intl.Segmenter`: those
// follow the engine's Unicode version, and every client must derive the same
// word positions from the same content forever.

/** Flat [start, end] pairs, inclusive, sorted. */
type Ranges = readonly number[];

function inRanges(ranges: Ranges, cp: number): boolean {
	let lo = 0;
	let hi = ranges.length / 2 - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		if (cp < ranges[mid * 2]) hi = mid - 1;
		else if (cp > ranges[mid * 2 + 1]) lo = mid + 1;
		else return true;
	}
	return false;
}

/** Ideographs and kana: each is a word of its own. */
const V2_ONE_CHAR_WORDS: Ranges = [
	0x3005, 0x3007, 0x3041, 0x3096, 0x309d, 0x309f, 0x30a1, 0x30fa, 0x30fd, 0x30ff, 0x31f0, 0x31ff,
	0x3400, 0x4dbf, 0x4e00, 0x9fff, 0xf900, 0xfaff, 0xff66, 0xff6f, 0xff71, 0xff9d, 0x1b000, 0x1b16f,
	0x20000, 0x3ffff,
];

/** Voicing marks and the long-vowel mark: they belong to the kana before them. */
const V2_KANA_MARKS: Ranges = [0x3099, 0x309c, 0x30fc, 0x30fc, 0xff70, 0xff70, 0xff9e, 0xff9f];

/**
 * Opening brackets and quotes. ASCII `"` and `'` are left out: they open and
 * close alike. Some marks open in one language and close in another, so one
 * only starts a word where a word follows it directly.
 */
const V2_OPENING: Ranges = [
	0x0028, 0x0028, 0x005b, 0x005b, 0x007b, 0x007b, 0x00ab, 0x00ab, 0x2018, 0x2018, 0x201a, 0x201a,
	0x201c, 0x201c, 0x201e, 0x201e, 0x2039, 0x2039, 0x3008, 0x3008, 0x300a, 0x300a, 0x300c, 0x300c,
	0x300e, 0x300e, 0x3010, 0x3010, 0x3014, 0x3014, 0x3016, 0x3016, 0x3018, 0x3018, 0x301a, 0x301a,
	0x301d, 0x301d, 0xff08, 0xff08, 0xff3b, 0xff3b, 0xff5b, 0xff5b, 0xff5f, 0xff5f, 0xff62, 0xff62,
];

/** Letters, digits and combining marks of the scripts v2 reads, ideographs included. */
const V2_WORD: Ranges = [
	0x0030, 0x0039, 0x0041, 0x005a, 0x0061, 0x007a, 0x00aa, 0x00aa, 0x00b5, 0x00b5, 0x00ba, 0x00ba,
	0x00c0, 0x00d6, 0x00d8, 0x00f6, 0x00f8, 0x02ff, 0x0300, 0x036f, 0x0370, 0x0373, 0x0376, 0x0377,
	0x037b, 0x037d, 0x037f, 0x037f, 0x0386, 0x0386, 0x0388, 0x03ff, 0x0400, 0x0481, 0x0483, 0x052f,
	0x0531, 0x0556, 0x0560, 0x0588, 0x0591, 0x05bd, 0x05bf, 0x05bf, 0x05c1, 0x05c2, 0x05c4, 0x05c5,
	0x05c7, 0x05c7, 0x05d0, 0x05ea, 0x05ef, 0x05f2, 0x0610, 0x061a, 0x0620, 0x0669, 0x066e, 0x06d3,
	0x06d5, 0x06ff, 0x0710, 0x074f, 0x0750, 0x077f, 0x0780, 0x07b1, 0x07c0, 0x07f5, 0x08a0, 0x08ff,
	0x0900, 0x0963, 0x0966, 0x097f, 0x0980, 0x0dff, 0x0e01, 0x0e3a, 0x0e40, 0x0e4e, 0x0e50, 0x0e59,
	0x0e81, 0x0edf, 0x0f00, 0x0fff, 0x1000, 0x109f, 0x10a0, 0x10ff, 0x1100, 0x11ff, 0x1200, 0x135f,
	0x1369, 0x139f, 0x13a0, 0x13ff, 0x1401, 0x166c, 0x166f, 0x167f, 0x1681, 0x169a, 0x16a0, 0x16ea,
	0x1780, 0x17d3, 0x17d7, 0x17d7, 0x17dc, 0x17dd, 0x17e0, 0x17e9, 0x1810, 0x1819, 0x1820, 0x18aa,
	0x1950, 0x19df, 0x1a00, 0x1a1b, 0x1a20, 0x1a9f, 0x1ab0, 0x1aff, 0x1b00, 0x1b59, 0x1b80, 0x1bbf,
	0x1c00, 0x1c3a, 0x1c50, 0x1c7d, 0x1c80, 0x1cbf, 0x1d00, 0x1dff, 0x1e00, 0x1fbc, 0x1fc2, 0x1fcc,
	0x1fd0, 0x1fdb, 0x1fe0, 0x1fec, 0x1ff2, 0x1ffc, 0x20d0, 0x20ff, 0x2c00, 0x2c7f, 0x2c80, 0x2ce4,
	0x2d00, 0x2d2d, 0x2d30, 0x2d6f, 0x2d80, 0x2dde, 0x2de0, 0x2dff, 0x3005, 0x3007, 0x3041, 0x3096,
	0x3099, 0x309f, 0x30a1, 0x30fa, 0x30fc, 0x30ff, 0x3105, 0x312f, 0x3131, 0x318e, 0x31a0, 0x31bf,
	0x31f0, 0x31ff, 0x3400, 0x4dbf, 0x4e00, 0x9fff, 0xa000, 0xa48c, 0xa4d0, 0xa4fd, 0xa500, 0xa60c,
	0xa610, 0xa62b, 0xa640, 0xa69f, 0xa6a0, 0xa6f1, 0xa717, 0xa71f, 0xa722, 0xa788, 0xa78b, 0xa7ff,
	0xa800, 0xa82c, 0xa840, 0xa873, 0xa880, 0xa8c5, 0xa8d0, 0xa8d9, 0xa8e0, 0xa8f7, 0xa900, 0xa92d,
	0xa930, 0xa953, 0xa960, 0xa97f, 0xa980, 0xa9c0, 0xa9cf, 0xa9d9, 0xaa00, 0xaa59, 0xaa60, 0xaadd,
	0xab00, 0xab2f, 0xab30, 0xab5a, 0xab5c, 0xab69, 0xab70, 0xabea, 0xabec, 0xabf9, 0xac00, 0xd7a3,
	0xd7b0, 0xd7ff, 0xf900, 0xfaff, 0xfb00, 0xfb06, 0xfb13, 0xfb17, 0xfb1d, 0xfb28, 0xfb2a, 0xfb4f,
	0xfb50, 0xfdfb, 0xfe20, 0xfe2f, 0xfe70, 0xfefc, 0xff10, 0xff19, 0xff21, 0xff3a, 0xff41, 0xff5a,
	0xff66, 0xff9f, 0xffa0, 0xffdc, 0x1b000, 0x1b16f, 0x1d400, 0x1d7ff, 0x20000, 0x3ffff,
];

/**
 * Symbols that stand as a word on their own (`§`, `€`, `&`, `→`, emoji): every
 * `\p{S}` code point of Unicode 16 that `V2_WORD` leaves out, and a few more.
 * `*` is left out on purpose: a `* * *` scene break is not read aloud.
 */
const V2_SYMBOL: Ranges = [
	0x0023, 0x0026, 0x002b, 0x002b, 0x003c, 0x003e, 0x0040, 0x0040, 0x005e, 0x005e, 0x0060, 0x0060,
	0x007c, 0x007c, 0x007e, 0x007e, 0x00a2, 0x00a9, 0x00ac, 0x00ac, 0x00ae, 0x00b4, 0x00b6, 0x00b6,
	0x00b8, 0x00b9, 0x00bc, 0x00be, 0x00d7, 0x00d7, 0x00f7, 0x00f7, 0x0375, 0x0375, 0x0384, 0x0385,
	0x0482, 0x0482, 0x058d, 0x058f, 0x0606, 0x0608, 0x060b, 0x060b, 0x060e, 0x060f, 0x07f6, 0x07f6,
	0x07fe, 0x07ff, 0x0888, 0x0888, 0x0e3f, 0x0e3f, 0x166d, 0x166d, 0x17db, 0x17db, 0x1940, 0x1940,
	0x19e0, 0x19ff, 0x1b61, 0x1b6a, 0x1b74, 0x1b7c, 0x1fbd, 0x1fbd, 0x1fbf, 0x1fc1, 0x1fcd, 0x1fcf,
	0x1fdd, 0x1fdf, 0x1fed, 0x1fef, 0x1ffd, 0x1ffe, 0x2030, 0x2031, 0x2044, 0x2044, 0x2052, 0x2052,
	0x2070, 0x20cf, 0x2100, 0x2429, 0x2440, 0x244a, 0x2460, 0x2bff, 0x2ce5, 0x2cea, 0x2e50, 0x2e51,
	0x2e80, 0x2e99, 0x2e9b, 0x2ef3, 0x2f00, 0x2fd5, 0x2ff0, 0x2fff, 0x3004, 0x3004, 0x3012, 0x3013,
	0x3020, 0x3020, 0x3036, 0x3037, 0x303e, 0x303f, 0x3190, 0x3191, 0x3196, 0x319f, 0x31c0, 0x31e5,
	0x31ef, 0x31ef, 0x3200, 0x33ff, 0x4dc0, 0x4dff, 0xa490, 0xa4c6, 0xa700, 0xa716, 0xa720, 0xa721,
	0xa789, 0xa78a, 0xa836, 0xa839, 0xab5b, 0xab5b, 0xab6a, 0xab6b, 0xfb29, 0xfb29, 0xfdfc, 0xfdff,
	0xfe62, 0xfe62, 0xfe64, 0xfe66, 0xfe69, 0xfe69, 0xff04, 0xff04, 0xff0b, 0xff0b, 0xff1c, 0xff1e,
	0xff3e, 0xff3e, 0xff40, 0xff40, 0xff5c, 0xff5c, 0xff5e, 0xff5e, 0xffe0, 0xffe6, 0xffe8, 0xffee,
	0xfffc, 0xfffd, 0x10137, 0x1013f, 0x10179, 0x10189, 0x1018c, 0x1018e, 0x10190, 0x1019c, 0x101a0,
	0x101a0, 0x101d0, 0x101fc, 0x10877, 0x10878, 0x10ac8, 0x10ac8, 0x10d8e, 0x10d8f, 0x1173f, 0x1173f,
	0x11fd5, 0x11ff1, 0x16b3c, 0x16b3f, 0x16b45, 0x16b45, 0x1bc9c, 0x1bc9c, 0x1cc00, 0x1ccef, 0x1cd00,
	0x1ceb3, 0x1cf50, 0x1cfc3, 0x1d000, 0x1d0f5, 0x1d100, 0x1d126, 0x1d129, 0x1d164, 0x1d16a, 0x1d16c,
	0x1d183, 0x1d184, 0x1d18c, 0x1d1a9, 0x1d1ae, 0x1d1ea, 0x1d200, 0x1d241, 0x1d245, 0x1d245, 0x1d300,
	0x1d356, 0x1d800, 0x1d9ff, 0x1da37, 0x1da3a, 0x1da6d, 0x1da74, 0x1da76, 0x1da83, 0x1da85, 0x1da86,
	0x1e14f, 0x1e14f, 0x1e2ff, 0x1e2ff, 0x1ecac, 0x1ecac, 0x1ecb0, 0x1ecb0, 0x1ed2e, 0x1ed2e, 0x1eef0,
	0x1eef1, 0x1f000, 0x1fb92, 0x1fb94, 0x1fbef,
];

/** v1 folds that v2 keeps: the ones that decide boundaries, not how a word is spelled. */
const V2_STRUCTURAL_FOLD = buildStructuralFold();

function buildStructuralFold(): Map<number, string> {
	const m = new Map<number, string>();
	const keep = [0x00ad, 0xfeff, 0x00a0, 0x1680, 0x180e, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000];
	// ZWNJ and ZWJ stay: they spell Persian words and emoji sequences.
	keep.push(0x200b, 0x200e, 0x200f);
	for (let cp = 0x2000; cp <= 0x200a; cp++) keep.push(cp);
	keep.push(0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2043, 0x2026);
	for (const cp of keep) {
		const folded = CP_FOLD.get(cp);
		if (folded !== undefined) m.set(cp, folded);
	}
	return m;
}

function normalizeV2(cp: number): string {
	if (cp >= 0x20 && cp <= 0x7e) return String.fromCharCode(cp);
	if (cp === 0x09 || cp === 0x0a || cp === 0x0b || cp === 0x0c || cp === 0x0d) {
		return String.fromCharCode(cp);
	}
	if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return "";
	// Storage (Postgres, SQLite UTF-8) writes a lone surrogate as U+FFFD; counting it as that keeps
	// the word count equal before and after a round trip.
	if (cp >= 0xd800 && cp <= 0xdfff) return "\ufffd";
	return V2_STRUCTURAL_FOLD.get(cp) ?? String.fromCodePoint(cp);
}

/**
 * Which tokenizer rules a book's word positions are defined by. Stored and
 * synced per book; changing a book's version re-numbers every word in it.
 */
export type TokenizerVersion = 1 | 2;

export const SUPPORTED_TOKENIZER_VERSIONS: readonly TokenizerVersion[] = [1, 2];

/**
 * Tokenizer for a new import by the book-format importer. Clients older than
 * `tokenizer:v2` never receive such a book (sync capability gate).
 */
export const IMPORT_TOKENIZER_VERSION: TokenizerVersion = 2;

/** The legacy importers' books stay v1, so their word numbers match what they always were. */
export const LEGACY_IMPORT_TOKENIZER_VERSION: TokenizerVersion = 1;

/**
 * Serial chapters stay on v1 for good: the server keeps no chapter text, so
 * every device re-fetches and counts a chapter itself, and a device that only
 * knows v1 must land on the same words a v2 device stored the position in.
 */
export const CHAPTER_TOKENIZER_VERSION: TokenizerVersion = 1;

/**
 * A stored version as the rules to apply. The sync gate keeps unsupported
 * versions off this client, so anything else is a pre-column row: v1.
 */
export function tokenizerVersionOf(stored: number | null | undefined): TokenizerVersion {
	return stored === 2 ? 2 : 1;
}

interface TokenizerRules {
	normalize(cp: number): string;
	/** `c` is one codepoint. */
	isWordChar(c: string): boolean;
	/** A token without one readable char is dropped. */
	isReadable(c: string): boolean;
	/** Each ideograph or kana is a word of its own; null when the rules never split runs. */
	isIdeograph: ((c: string) => boolean) | null;
	isKanaMark: (c: string) => boolean;
	isOpening: (c: string) => boolean;
}

const RULES_V1: TokenizerRules = {
	normalize: approximate,
	isWordChar: isWordCharV1,
	isReadable: isWordCharV1,
	isIdeograph: null,
	isKanaMark: () => false,
	isOpening: () => false,
};

const isWordCharV2 = (c: string) => inRanges(V2_WORD, c.codePointAt(0) ?? 0);

const RULES_V2: TokenizerRules = {
	normalize: normalizeV2,
	isWordChar: isWordCharV2,
	isReadable: (c) => {
		const cp = c.codePointAt(0) ?? 0;
		return inRanges(V2_WORD, cp) || inRanges(V2_SYMBOL, cp);
	},
	isIdeograph: (c) => inRanges(V2_ONE_CHAR_WORDS, c.codePointAt(0) ?? 0),
	isKanaMark: (c) => inRanges(V2_KANA_MARKS, c.codePointAt(0) ?? 0),
	isOpening: (c) => inRanges(V2_OPENING, c.codePointAt(0) ?? 0),
};

// ─── Tokenize ───────────────────────────────────────────────────────────────

/**
 * Tokenize content into a word stream. v1 matches the rsvpnano device; v2
 * keeps every script and symbol and splits ideographs into single words.
 * Each entry's `byteOffset` is the UTF-8 byte offset of the source codepoint
 * that produced the word's first character.
 */
export function buildWordIndexFromTokenizer(
	content: string,
	version: TokenizerVersion = 1,
): WordEntry[] {
	const rules = version === 2 ? RULES_V2 : RULES_V1;
	const { isWordChar, isIdeograph, isKanaMark, isOpening } = rules;

	// Phase 1: normalize source into parallel per-codepoint (chars, srcBytes).
	const chars: string[] = [];
	const srcBytes: number[] = [];

	let srcByte = 0;
	for (let i = 0; i < content.length; ) {
		const cp = content.codePointAt(i) ?? 0;
		const cpStep = cp >= 0x10000 ? 2 : 1;
		const cpBytes = utf8ByteLengthOfCodePoint(cp);
		const startByte = srcByte;
		srcByte += cpBytes;
		i += cpStep;

		const replacement = rules.normalize(cp);
		if (replacement.length === 0) continue;
		for (const ch of replacement) {
			chars.push(ch);
			srcBytes.push(startByte);
		}
	}

	// Phase 2: tokenize normalized stream.
	const entries: WordEntry[] = [];

	let pendingToken: string | null = null;
	let pendingTokenByte = 0;
	let pendingTokenBreakBefore = false;

	let currentWord = "";
	let currentWordByte = 0;
	let currentWordBreakBefore = false;
	let currentHasWordChar = false;
	let currentHasIdeograph = false;

	let pendingBreakBefore = false;
	let newlineRun = 0;

	const hasReadableChar = (token: string): boolean => {
		for (const ch of token) if (rules.isReadable(ch)) return true;
		return false;
	};

	const flushPending = () => {
		if (pendingToken === null) return;
		const entry: WordEntry = { word: pendingToken, byteOffset: pendingTokenByte };
		if (pendingTokenBreakBefore && entries.length > 0) entry.breakBefore = true;
		entries.push(entry);
		pendingToken = null;
		pendingTokenBreakBefore = false;
	};

	const finishToken = (rawToken: string, byteOffset: number, breakBefore: boolean) => {
		if (rawToken.length === 0) return;
		// rawToken is already whitespace-free (chars only accumulate non-boundary).
		if (isEllipsisToken(rawToken)) {
			if (pendingToken !== null) pendingToken += "...";
			return;
		}
		if (isHyphenToken(rawToken)) {
			flushPending();
			pendingToken = "-";
			pendingTokenByte = byteOffset;
			pendingTokenBreakBefore = breakBefore;
			return;
		}
		if (!hasReadableChar(rawToken)) return;
		flushPending();
		pendingToken = rawToken;
		pendingTokenByte = byteOffset;
		pendingTokenBreakBefore = breakBefore;
	};

	const flushCurrent = () => {
		currentHasWordChar = false;
		currentHasIdeograph = false;
		if (currentWord.length === 0) return;
		finishToken(currentWord, currentWordByte, currentWordBreakBefore);
		currentWord = "";
	};

	const n = chars.length;
	for (let i = 0; i < n; i++) {
		const c = chars[i];
		const code = c.charCodeAt(0);

		if (c === "\n") {
			newlineRun++;
			if (newlineRun >= 2) pendingBreakBefore = true;
			flushCurrent();
			continue;
		}

		if (code <= 0x20) {
			newlineRun = 0;
			flushCurrent();
			continue;
		}
		newlineRun = 0;

		if (c === "-") {
			const prevReadable = currentWord.length > 0 && isWordChar(lastCodePoint(currentWord));
			const next = i + 1 < n ? chars[i + 1] : "";
			// An ideograph is a word of its own, so a hyphen beside one cannot join.
			const inline =
				prevReadable &&
				next !== "" &&
				next !== "-" &&
				isWordChar(next) &&
				!(isIdeograph && (isIdeograph(lastCodePoint(currentWord)) || isIdeograph(next)));
			if (inline) {
				currentWord += c;
				continue;
			}
			flushCurrent();
			let j = i;
			while (j + 1 < n && chars[j + 1] === "-") j++;
			finishToken("-", srcBytes[i], pendingBreakBefore);
			pendingBreakBefore = false;
			i = j;
			continue;
		}

		if (c === "." && i + 2 < n && chars[i + 1] === "." && chars[i + 2] === ".") {
			currentWord += "...";
			i += 2;
			while (i + 1 < n && chars[i + 1] === ".") i++;
			flushCurrent();
			continue;
		}

		if (isIdeograph) {
			// Punctuation stays on the word it follows; a new ideograph, or a
			// letter after one, starts the next word, and so does an opening mark
			// right before a word, unless it follows a letter (`f(x)`, and German
			// „…“, where “ closes).
			const ideograph = isIdeograph(c);
			const wordChar = ideograph || isWordChar(c);
			if (isKanaMark(c) && currentHasIdeograph) {
				// Joins the kana before it.
			} else if (
				(ideograph && currentHasWordChar) ||
				(wordChar && currentHasIdeograph) ||
				(currentHasWordChar &&
					isOpening(c) &&
					(currentHasIdeograph || !isWordChar(lastCodePoint(currentWord))) &&
					!isOpening(lastCodePoint(currentWord)) &&
					opensWord(chars, i + 1, isOpening, isWordChar))
			) {
				flushCurrent();
			}
			if (wordChar) currentHasWordChar = true;
			if (ideograph) currentHasIdeograph = true;
		}

		if (currentWord.length === 0) {
			currentWordByte = srcBytes[i];
			currentWordBreakBefore = pendingBreakBefore;
			pendingBreakBefore = false;
		}
		currentWord += c;
	}

	flushCurrent();
	flushPending();

	return entries;
}

/** Whether a word char follows at `from`, past any further opening marks. */
function opensWord(
	chars: readonly string[],
	from: number,
	isOpening: (c: string) => boolean,
	isWordChar: (c: string) => boolean,
): boolean {
	let j = from;
	while (j < chars.length && isOpening(chars[j])) j++;
	return j < chars.length && isWordChar(chars[j]);
}

function lastCodePoint(s: string): string {
	const last = s.charCodeAt(s.length - 1);
	if (last >= 0xdc00 && last <= 0xdfff && s.length >= 2) return s.slice(-2);
	return s[s.length - 1];
}
