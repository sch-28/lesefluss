export type Owner = "view" | "rsvp" | "voice" | "preview";
export type SaveSource = "scroll" | "page-turn" | "jump" | "rsvp" | "voice";

export type PositionController = {
	word(): number;
	owner(): Owner;
	/**
	 * Hands the position to `owner`. Taking "preview" remembers the word so
	 * `endPreview` can return to it; a preview never saves.
	 */
	take(owner: Owner): void;
	endPreview(): number;
	/**
	 * The only way the position changes: a user action through the current
	 * owner. Returns false, and changes nothing, when `from` does not own the
	 * position or the word is out of range.
	 */
	navigate(word: number, source: SaveSource, from: Owner): boolean;
	/** Fires on every accepted navigation, the view's re-seek target included. */
	subscribe(cb: (word: number, source: SaveSource) => void): () => void;
};

/**
 * Mounting, laying out, relayout and unmounting never move the position; only
 * `navigate` does. One controller lives per open book, outside any component,
 * so a second mount of the view reads the live word instead of a stale seed.
 */
export function createPositionController(opts: {
	word: number;
	wordCount: number;
	save: (word: number, source: SaveSource) => void;
}): PositionController {
	const clamp = (w: number) => Math.max(0, Math.min(opts.wordCount - 1, Math.floor(w)));
	let word = opts.wordCount > 0 ? clamp(opts.word) : 0;
	let owner: Owner = "view";
	let beforePreview: { word: number; owner: Owner } | null = null;
	const subs = new Set<(word: number, source: SaveSource) => void>();

	return {
		word: () => (beforePreview ? beforePreview.word : word),
		owner: () => owner,
		take(next) {
			if (next === "preview" && owner !== "preview") beforePreview = { word, owner };
			owner = next;
		},
		endPreview() {
			if (beforePreview) {
				word = beforePreview.word;
				owner = beforePreview.owner;
				beforePreview = null;
			}
			return word;
		},
		navigate(next, source, from) {
			if (from !== owner || opts.wordCount === 0 || !Number.isFinite(next)) return false;
			if (next < 0 || next >= opts.wordCount) return false;
			word = Math.floor(next);
			if (owner !== "preview") opts.save(word, source);
			for (const cb of subs) cb(word, source);
			return true;
		},
		subscribe(cb) {
			subs.add(cb);
			return () => subs.delete(cb);
		},
	};
}
