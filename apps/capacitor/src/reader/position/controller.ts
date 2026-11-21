import { clampWord } from "../../pages/reader/external-position";
import type { SaveSource } from "../../test-hooks/reader";
import { createIntent, type ScrollVerdict } from "./intent";
import type { SaveWriter } from "./save-writer";

/** The reader's word and where its line sits, in px from the viewport top. Only the word is saved. */
export type KeptWord = { word: number; offsetPx: number };

/** What a layout gives the controller; it reports input, never a position of its own accord. */
export type PositionView = {
	/** Where the reader is now: the first visible word and its line's offset. */
	sample(): KeptWord | null;
	/** The current offset of `word`'s line, or null when it is not laid out. */
	offsetOf(word: number): number | null;
	/** Shows `kept`; returns the scroll top it aims at, or null when it scrolls nothing. */
	seek(kept: KeptWord): number | null;
};

export type PositionListener = (word: number, source: SaveSource) => void;

export type PositionController = {
	word(): number;
	kept(): KeptWord;
	/** One mount of a layout; a detach from an earlier mount is ignored. */
	attach(view: PositionView): () => void;
	press(): void;
	release(): void;
	wheel(): void;
	key(): void;
	scroll(): void;
	scrollEnd(top: number): void;
	/** An explicit jump (contents, search, a bookmark): shows its word at the top and saves it. */
	navigate(word: number, source: SaveSource): void;
	/** Fonts, size, column or content changed: re-show the kept word, never re-sample it. */
	relayout(): void;
	subscribe(listener: PositionListener): () => void;
	dispose(): Promise<void>;
};

const SHIFT_TOLERANCE_PX = 1;

/**
 * The position changes only at explicit user navigation (KOReader's rule,
 * TASK-206). Owned per book outside the component lifecycle, so a remount
 * attaches a new view to the same kept word.
 */
export function createPositionController(options: {
	word: number;
	wordCount: number;
	writer: SaveWriter;
}): PositionController {
	const { wordCount, writer } = options;
	const intent = createIntent();
	const listeners = new Set<PositionListener>();
	let kept: KeptWord = { word: clampWord(options.word, wordCount), offsetPx: 0 };
	let view: PositionView | null = null;
	let mount = 0;
	let relayoutDeferred = false;

	const seek = () => {
		if (!view) return;
		const target = view.seek(kept);
		if (target !== null) intent.aim(target);
	};

	const moveTo = (next: KeptWord, source: SaveSource) => {
		const changed = next.word !== kept.word;
		kept = next;
		if (!changed) return;
		writer.save(next.word, source);
		for (const listener of listeners) listener(next.word, source);
	};

	const reaim = () => {
		relayoutDeferred = false;
		if (!view) return;
		const offset = view.offsetOf(kept.word);
		if (offset === null || Math.abs(offset - kept.offsetPx) > SHIFT_TOLERANCE_PX) seek();
	};

	const settle = (verdict: ScrollVerdict) => {
		if (verdict === "user") {
			relayoutDeferred = false;
			const sample = view?.sample();
			if (sample)
				moveTo({ word: clampWord(sample.word, wordCount), offsetPx: sample.offsetPx }, "settle");
		} else if (relayoutDeferred && !intent.inGesture()) {
			reaim();
		}
	};

	return {
		word: () => kept.word,
		kept: () => kept,
		attach(next) {
			const token = ++mount;
			view = next;
			relayoutDeferred = false;
			seek();
			return () => {
				if (token === mount) view = null;
			};
		},
		press: () => intent.press(),
		release: () => settle(intent.release()),
		wheel: () => intent.wheel(),
		key: () => intent.key(),
		scroll: () => intent.scroll(),
		scrollEnd: (top) => settle(intent.scrollEnd(top)),
		navigate(word, source) {
			relayoutDeferred = false;
			moveTo({ word: clampWord(word, wordCount), offsetPx: 0 }, source);
			seek();
		},
		relayout() {
			intent.interrupt();
			if (intent.inGesture()) {
				relayoutDeferred = true;
				return;
			}
			reaim();
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		async dispose() {
			view = null;
			mount++;
			listeners.clear();
			await writer.dispose();
		},
	};
}
