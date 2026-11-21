/**
 * Build a `.rsvp` document for the rsvpnano firmware.
 *
 * Two format versions are supported:
 *
 * v1 (legacy, kept for sideload compatibility with upstream rsvpnano):
 *   The body text is shipped raw with `@chapter` directives interleaved. The
 *   device tokenizes on first open. App ↔ device word streams may drift
 *   because both tokenizers run independently.
 *
 *     @rsvp 1
 *     @title <title>
 *     @author <author>
 *     @source <source>
 *
 *     @chapter <chapter title>
 *     <body lines, leading `@` escaped to `@@`>
 *
 * v2 (lesefluss canonical):
 *   The app ships the canonical word list directly, computed via the
 *   `@lesefluss/core` WordIndex. The device skips its own tokenizer and
 *   populates `WordRecord[]` straight from the list, guaranteeing matching
 *   word indices on both sides. Body bytes are not shipped because the
 *   device's reader is word-only at runtime.
 *
 *     @rsvp 2
 *     @title <title>
 *     @author <author>
 *     @source <source>
 *
 *     @words <N>
 *     <word>           (N lines, raw. Parser is count-bounded so leading `@`
 *                       in word text is safe)
 *
 *     @paragraphs <M>
 *     <wordIndex>      (M lines)
 *
 *     @chapters <K>
 *     <wordIndex>\t<title>  (K lines)
 */

import type { WordIndex } from "@lesefluss/core";
import { utf8ByteLength } from "@lesefluss/core";

/** A v1 chapter: where the body is cut into `@chapter` blocks. */
export type RsvpV1Chapter = {
	title: string;
	startByte: number;
};

/** A v2 chapter: an index into the shipped word list, the unit the device reads. */
export type RsvpChapter = {
	title: string;
	startWord: number;
};

type CommonInput = {
	title: string;
	author?: string | null;
	source?: string | null;
	body: string;
};

/** Empty / undefined chapters → a single synthetic chapter (v1) or no chapter markers (v2). */
export type BuildRsvpDocumentInput =
	| (CommonInput & { version?: 1; wordIndex?: undefined; chapters?: RsvpV1Chapter[] })
	| (CommonInput & {
			version?: 2;
			wordIndex: WordIndex;
			chapters?: RsvpChapter[];
			stream?: RsvpStreamVersion;
	  });

type V1Input = CommonInput & { chapters?: RsvpV1Chapter[] };
type V2Input = CommonInput & {
	wordIndex: WordIndex;
	chapters?: RsvpChapter[];
	stream?: RsvpStreamVersion;
};

/**
 * How the app writes a v2 word list. Stream 1 is the bytes every upload had
 * before tokenizer v2, frozen for tokenizer-v1 books; stream 2 is for
 * tokenizer-v2 books. A device copy written with another stream than its book
 * now gets is sent again (`device_book_revisions.stream_version`).
 */
export type RsvpStreamVersion = 1 | 2;

/**
 * The firmware cuts a line at 4096 bytes and reads the rest as the next word,
 * which shifts every later word; a word line of exactly 4096 bytes even adds an
 * empty word. Stream 2 cuts an over-long word to fit instead, so the device
 * counts the same words as the app.
 */
export const MAX_DEVICE_WORD_BYTES = 4095;

const TEXT_ENCODER = new TextEncoder();
const LF = "\n";
const TAB = "\t";

function directiveText(value: string): string {
	return value.replace(/[\r\n\t]+/g, " ").trim();
}

function escapeBody(text: string): string {
	return text.replace(/(^|\n)@/g, (_match, prefix) => `${prefix}@@`);
}

function sliceBody(body: string, start: number, end: number): string {
	return body.slice(start, end).replace(/^\s+|\s+$/g, "");
}

function buildV1(input: V1Input): Uint8Array {
	const lines: string[] = [];
	lines.push("@rsvp 1");
	const title = directiveText(input.title || "Untitled");
	lines.push(`@title ${title}`);
	const author = input.author ? directiveText(input.author) : "";
	if (author) lines.push(`@author ${author}`);
	const source = input.source ? directiveText(input.source) : "";
	if (source) lines.push(`@source ${source}`);
	lines.push("");

	const sorted = (input.chapters ?? [])
		.filter((c) => Number.isFinite(c.startByte) && c.startByte >= 0)
		.slice()
		.sort((a, b) => a.startByte - b.startByte);

	if (sorted.length === 0) {
		lines.push(`@chapter ${title}`);
		const escaped = escapeBody(input.body.replace(/^\s+|\s+$/g, ""));
		if (escaped) lines.push(escaped);
	} else {
		for (let i = 0; i < sorted.length; i++) {
			const chapter = sorted[i];
			const sliceStart = i === 0 ? 0 : chapter.startByte;
			const sliceEnd = i + 1 < sorted.length ? sorted[i + 1].startByte : input.body.length;
			const chapterTitle = directiveText(chapter.title || `Chapter ${i + 1}`);
			lines.push(`@chapter ${chapterTitle}`);
			const slice = sliceBody(input.body, sliceStart, sliceEnd);
			if (slice) lines.push(escapeBody(slice));
			lines.push("");
		}
		if (lines[lines.length - 1] === "") lines.pop();
	}

	return TEXT_ENCODER.encode(`${lines.join(LF)}${LF}`);
}

function fitDeviceLine(word: string): string {
	if (utf8ByteLength(word) <= MAX_DEVICE_WORD_BYTES) return word;
	let bytes = 0;
	let end = 0;
	for (const ch of word) {
		const size = utf8ByteLength(ch);
		if (bytes + size > MAX_DEVICE_WORD_BYTES) break;
		bytes += size;
		end += ch.length;
	}
	return word.slice(0, end);
}

function buildV2(input: V2Input): Uint8Array {
	const stream = input.stream ?? 1;
	const idx = input.wordIndex;
	const entries = idx.listEntries();

	// Paragraph word indices. Mirror the reader's paragraph split (`\n\n`) so
	// the device's chapter/paragraph navigation aligns with the app's.
	const paragraphs = input.body.split("\n\n");
	const paragraphWordIndices: number[] = [];
	let byte = 0;
	for (let i = 0; i < paragraphs.length; i++) {
		paragraphWordIndices.push(idx.firstShownWord(byte) as number);
		byte += utf8ByteLength(paragraphs[i]) + 2; // +2 = "\n\n" separator (always 2 bytes)
	}

	const chapterEntries = (input.chapters ?? [])
		.filter(
			(c) => Number.isInteger(c.startWord) && c.startWord >= 0 && c.startWord < entries.length,
		)
		.map((c) => ({ wordIndex: c.startWord, title: directiveText(c.title || "") }))
		.sort((a, b) => a.wordIndex - b.wordIndex);

	const lines: string[] = [];
	lines.push("@rsvp 2");
	lines.push(`@title ${directiveText(input.title || "Untitled")}`);
	if (input.author) lines.push(`@author ${directiveText(input.author)}`);
	if (input.source) lines.push(`@source ${directiveText(input.source)}`);
	lines.push("");

	const wordsHeader = lines.length;
	lines.push(`@words ${entries.length}`);
	let nlInWords = 0;
	for (const e of entries) {
		// Guard: e.word must not contain newlines. If it does, the firmware's
		// line-by-line parser will see more lines than `entries.length` and the
		// count-bounded v2 block accounting falls apart. Tokenizer should never
		// emit \n inside a word; assert + strip as a safety net.
		let word = e.word;
		if (word.indexOf("\n") >= 0) {
			nlInWords++;
			word = word.replace(/\n/g, "");
		}
		lines.push(stream === 2 ? fitDeviceLine(word) : word);
	}
	const parasHeader = lines.length;
	lines.push(`@paragraphs ${paragraphWordIndices.length}`);
	for (const w of paragraphWordIndices) lines.push(String(w));

	const chaptersHeader = lines.length;
	lines.push(`@chapters ${chapterEntries.length}`);
	for (const c of chapterEntries) lines.push(`${c.wordIndex}${TAB}${c.title}`);

	// Diagnostics: surface alignment between declared counts and pushed lines.
	// nlInWords > 0 indicates a tokenizer bug (we sanitized but want to know).
	if (typeof console !== "undefined") {
		console.log(
			`[rsvp-v2] stream=${stream} pushed words=${parasHeader - wordsHeader - 1} declared=${entries.length} ` +
				`paragraphs=${chaptersHeader - parasHeader - 1}/${paragraphWordIndices.length} ` +
				`chapters=${lines.length - chaptersHeader - 1}/${chapterEntries.length} ` +
				`nlInWords=${nlInWords}`,
		);
	}

	return TEXT_ENCODER.encode(lines.join(LF) + LF);
}

export function buildRsvpDocument(input: BuildRsvpDocumentInput): Uint8Array {
	return input.wordIndex ? buildV2(input) : buildV1(input);
}
