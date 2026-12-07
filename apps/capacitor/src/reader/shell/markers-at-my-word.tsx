import { type ReactNode, useEffect, useState } from "react";
import type { PositionController } from "../position/controller";

/** Follows the reading word itself, so a move re-renders the markers, not the reader around them. */
export function MarkersAtMyWord({
	controller,
	fallbackWord,
	children,
}: {
	controller: PositionController | undefined;
	fallbackWord: number;
	children: (myWord: number) => ReactNode;
}) {
	const [word, setWord] = useState(() => controller?.word() ?? fallbackWord);
	useEffect(() => {
		if (!controller) return;
		setWord(controller.word());
		return controller.subscribe(setWord);
	}, [controller]);
	return children(word);
}
