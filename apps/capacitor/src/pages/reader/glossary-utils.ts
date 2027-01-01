/** 8-byte hex id generator for glossary entries (parallels the book id format). */
export function generateGlossaryId(): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(8)))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

/** Escape regex metacharacters in a label. */
export function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const WORD_CHAR = "[\\p{L}\\p{N}_]";

/** Matches any of the labels as whole words; where two fit, the longer one ("Rose Bennet" before "Rose"). */
export function buildLabelRegex(labels: readonly string[], flags: string): RegExp {
	const alternation = [...labels]
		.sort((a, b) => b.length - a.length)
		.map(escapeRegex)
		.join("|");
	return new RegExp(`(?<!${WORD_CHAR})(?:${alternation})(?!${WORD_CHAR})`, `${flags}u`);
}

/**
 * Strip surrounding punctuation/symbols from a glossary label. A long-press
 * selection on "pause." should yield the entry label "pause", and quoted
 * selections like `"Harmony"` should yield `Harmony`. Internal characters
 * (spaces, hyphens, apostrophes inside the term) are preserved.
 */
export function normalizeGlossaryLabel(s: string): string {
	return s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").trim();
}
