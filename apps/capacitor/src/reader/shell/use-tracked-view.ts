import { useEffect, useMemo, useRef, useState } from "react";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import type { PositionController } from "../position/controller";

type Visible = { first: number; last: number };

/** A page turn or a browse scroll moves the view without a position change, so the view is polled. */
const POLL_MS = 300;

/** The place being read while it is on screen: a chapter's first lines can stand below the last chapter's end. */
function shownWord(visible: Visible | null, controller: PositionController): number {
	const word = controller.word();
	if (!visible) return word;
	const isAtPlace = !controller.browseAnchor() && word >= visible.first && word <= visible.last;
	return isAtPlace ? word : visible.first;
}

/**
 * The first word on screen, or RSVP's word, for the progress bar and the TOC;
 * and the reader interface for the bookmarks, whose user moves also count
 * these view moves, so the ribbon follows a page turn while browsing.
 */
export function useTrackedView(
	api: ReaderApi | null,
	controller: PositionController | undefined,
	isRsvp: boolean,
	goToWord: (word: number) => void,
) {
	const [word, setWord] = useState<number | null>(null);
	const moves = useRef(new Set<() => void>());
	useEffect(() => {
		if (!api || !controller) return;
		let last: Visible | null = null;
		const read = () => {
			const next = isRsvp ? null : api.visibleWords();
			setWord(shownWord(next, controller));
			if (next?.first === last?.first && next?.last === last?.last) return;
			last = next;
			for (const move of moves.current) move();
		};
		read();
		const timer = setInterval(read, POLL_MS);
		return () => clearInterval(timer);
	}, [api, controller, isRsvp]);

	const tracked = useMemo((): ReaderApi | null => {
		if (!api || !controller) return null;
		// RSVP's word is the one on screen; the layout under it stays where RSVP began.
		const visibleWords = isRsvp
			? () => ({ first: controller.word(), last: controller.word() })
			: api.visibleWords;
		return {
			...api,
			goToWord,
			visibleWords,
			currentWord: () => visibleWords()?.first ?? api.currentWord(),
			onUserNavigate(cb) {
				const stop = api.onUserNavigate(cb);
				const move = () => cb(api.currentWord(), "settle");
				moves.current.add(move);
				return () => {
					stop();
					moves.current.delete(move);
				};
			},
		};
	}, [api, controller, isRsvp, goToWord]);
	return { word, api: tracked };
}
