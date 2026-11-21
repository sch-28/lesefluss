import type { TokenizerVersion, WordIndex } from "@lesefluss/core";
import { buildRsvpDocument, type RsvpChapter, type RsvpStreamVersion } from "./builder";

export function rsvpStreamVersionFor(tokenizer: TokenizerVersion): RsvpStreamVersion {
	return tokenizer === 2 ? 2 : 1;
}

/** The `bookContent.chapters` JSON column as v2 chapters; malformed entries are dropped. */
export function parseStoredChapters(json: string | null | undefined): RsvpChapter[] {
	if (!json) return [];
	try {
		const parsed: unknown = JSON.parse(json);
		if (!Array.isArray(parsed)) return [];
		const out: RsvpChapter[] = [];
		for (const c of parsed) {
			if (typeof c?.title === "string" && typeof c?.startWord === "number") {
				out.push({ title: c.title, startWord: c.startWord });
			}
		}
		return out;
	} catch {
		return [];
	}
}

/**
 * The `.rsvp` v2 file a multi-book device receives. `wordIndex` must be built
 * from `body` with the book's own tokenizer version: stored chapter words index
 * that stream, and the device reads the word list shipped here. `stream`
 * defaults to stream 1, the bytes a tokenizer-v1 book has always been sent as.
 */
export function buildDeviceUpload(input: {
	title: string;
	author?: string | null;
	body: string;
	chaptersJson: string | null | undefined;
	wordIndex: WordIndex;
	stream?: RsvpStreamVersion;
}): { bytes: Uint8Array; chapterCount: number } {
	const chapters = parseStoredChapters(input.chaptersJson);
	const bytes = buildRsvpDocument({
		title: input.title,
		author: input.author,
		body: input.body,
		chapters,
		wordIndex: input.wordIndex,
		version: 2,
		stream: input.stream,
	});
	return { bytes, chapterCount: chapters.length };
}
