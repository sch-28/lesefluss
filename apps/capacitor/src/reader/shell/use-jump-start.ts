import { type RefObject, useCallback, useEffect, useState } from "react";

/** `query` is the library search a text hit was opened from, whose words the reader marks. */
export type JumpRequest = { word: number | null; query?: string; done: () => void };

/** The route clears `?at=` at once, before the book is up, so the word is latched above the book until a view takes it. */
export function useJumpRequest(at: number | undefined, query?: string): JumpRequest {
	const [jump, setJump] = useState(at === undefined ? null : { word: at, query });
	useEffect(() => {
		if (at !== undefined) setJump({ word: at, query });
	}, [at, query]);
	const done = useCallback(() => setJump(null), []);
	return { word: jump?.word ?? null, query: jump?.query, done };
}

/** Takes a ready view to the requested word once, as a jump that saves nothing until Read here; with a query, as `markHits`' hit there when it has one. */
export function useJumpStart(
	request: JumpRequest | undefined,
	goToWord: ((word: number) => void) | null,
	markHits?: RefObject<(word: number, query: string) => boolean>,
) {
	const { word, query, done } = request ?? { word: null };
	useEffect(() => {
		if (word === null || !goToWord || !done) return;
		done();
		if (!query || !markHits?.current(word, query)) goToWord(word);
	}, [word, query, goToWord, done, markHits]);
}
