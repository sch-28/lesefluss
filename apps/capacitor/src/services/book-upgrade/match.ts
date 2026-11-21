import {
	type AlignRefusal,
	type AlignResult,
	type AlignText,
	type EqualRun,
	type TokenizerVersion,
	WordIndex,
} from "@lesefluss/core";
import { alignOffThread } from "../sync/align-off-thread";

/** How an original's text was matched to a book's stored text, for telemetry. */
export type MatchPath = "checksum" | "alignment";

/**
 * Equal runs from the original's words (`from`) to the stored words (`to`),
 * both counted with the stored text's tokenizer.
 */
export type OriginalMatch =
	| {
			ok: true;
			path: MatchPath;
			runs: EqualRun[];
			originalIndex: WordIndex;
			sharedFraction: number;
	  }
	| { ok: false; path: "alignment"; reason: AlignRefusal; message: string; sharedFraction: number };

export type StoredText = {
	content: string;
	tokenizerVersion: TokenizerVersion;
	wordIndex: WordIndex;
};

export type Align = (a: AlignText, b: AlignText) => Promise<AlignResult>;

function identityRuns(wordCount: number): EqualRun[] {
	return wordCount > 0 ? [{ from: 0, to: 0, length: wordCount }] : [];
}

/**
 * Byte-identical text takes the fast path; anything else goes through the
 * aligner, off the main thread, and is refused below its thresholds.
 */
export async function matchOriginal(
	stored: StoredText,
	originalText: string,
	align: Align = alignOffThread,
): Promise<OriginalMatch> {
	if (originalText === stored.content) {
		return {
			ok: true,
			path: "checksum",
			runs: identityRuns(stored.wordIndex.wordCount),
			originalIndex: stored.wordIndex,
			sharedFraction: 1,
		};
	}
	const version = stored.tokenizerVersion;
	const result = await align(
		{ text: originalText, tokenizerVersion: version },
		{ text: stored.content, tokenizerVersion: version },
	);
	if (!result.ok) {
		return {
			ok: false,
			path: "alignment",
			reason: result.reason,
			message: result.message,
			sharedFraction: result.stats.sharedFraction,
		};
	}
	return {
		ok: true,
		path: "alignment",
		runs: result.runs,
		originalIndex: WordIndex.build(originalText, version),
		sharedFraction: result.stats.sharedFraction,
	};
}
