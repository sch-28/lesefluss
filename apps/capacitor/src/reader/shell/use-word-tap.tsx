import { useEffect, useRef, useState } from "react";
import DictionaryModal from "@/pages/reader/dictionary-modal";
import { stripPunct } from "@/pages/reader/rsvp-engine";
import type { BookModel } from "../model/book-model";
import type { PositionController } from "../position/controller";
import type { LayoutView } from "./use-layout-view";

function wordText({ text, wordChars }: BookModel, word: number): string {
	const end = word + 1 < wordChars.length ? wordChars[word + 1] : text.length;
	return stripPunct(text.slice(wordChars[word], end).trim());
}

/**
 * The classic reader's word taps: a tap saves the word and underlines it, a
 * second tap on the same word looks it up, while listening too. Browsing, a
 * tap only moves the browsed spot, so it never looks anything up.
 */
export function useWordTap(
	view: LayoutView | null,
	controller: PositionController | undefined,
	model: BookModel | undefined,
	options: {
		language: string | null;
		isVoiceOn: boolean;
		theme: string;
		onAddToGlossary: (word: string) => void;
		onSearch: (word: string) => void;
	},
) {
	const [lookup, setLookup] = useState<string | null>(null);
	const marked = useRef<number | null>(null);
	const { isVoiceOn } = options;

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new view or the voice's own underline drops the mark
	useEffect(() => {
		marked.current = null;
	}, [view, isVoiceOn]);

	useEffect(() => {
		if (!controller) return;
		return controller.subscribe((_word, source) => {
			if (source === "word-tap" || source === "read-aloud" || marked.current === null) return;
			marked.current = null;
			view?.decorations.setActiveWord(null);
		});
	}, [controller, view]);

	const wordTap = (word: number) => {
		if (!controller || !model) return;
		const isBrowsing = !!controller.browseAnchor();
		if (word === marked.current && !isBrowsing) {
			const text = wordText(model, word);
			if (text) setLookup(text);
			return;
		}
		controller.tapWord(word);
		if (isBrowsing) return;
		marked.current = word;
		// The voice shows its own word on the same decoration.
		if (!isVoiceOn) view?.decorations.setActiveWord(word);
	};

	const dictionary = (
		<DictionaryModal
			word={lookup}
			lang={options.language}
			onClose={() => setLookup(null)}
			onAddToGlossary={(word) => {
				setLookup(null);
				options.onAddToGlossary(word);
			}}
			onSearch={(word) => {
				setLookup(null);
				options.onSearch(word);
			}}
			theme={options.theme}
		/>
	);
	return { wordTap, dictionary, lookup: setLookup };
}
