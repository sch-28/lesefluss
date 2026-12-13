import { useCallback, useEffect, useState } from "react";

export type JumpRequest = { word: number | null; done: () => void };

/** The route clears `?at=` at once, before the book is up, so the word is latched above the book until a view takes it. */
export function useJumpRequest(at: number | undefined): JumpRequest {
	const [word, setWord] = useState(at ?? null);
	useEffect(() => {
		if (at !== undefined) setWord(at);
	}, [at]);
	const done = useCallback(() => setWord(null), []);
	return { word, done };
}

/** Takes a ready view to the requested word once, as a jump: the saved place stays until Read here. */
export function useJumpStart(
	request: JumpRequest | undefined,
	goToWord: ((word: number) => void) | null,
) {
	const word = request?.word ?? null;
	const done = request?.done;
	useEffect(() => {
		if (word === null || !goToWord || !done) return;
		done();
		goToWord(word);
	}, [word, goToWord, done]);
}
