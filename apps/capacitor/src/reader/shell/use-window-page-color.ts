import { type RefObject, useEffect } from "react";
import {
	IS_READER_WINDOW_SUPPORTED,
	setWindowPageColor,
	toHexColor,
} from "@/services/reader-window";

/** Hands the reader's page colour to the Android window, so a fullscreen side band matches it. */
export function useWindowPageColor(shell: RefObject<HTMLElement | null>, theme: string) {
	// biome-ignore lint/correctness/useExhaustiveDependencies: the theme repaints the shell; its colour is read after.
	useEffect(() => {
		if (!IS_READER_WINDOW_SUPPORTED) return;
		// ThemeProvider sets the theme class in its own effect, which runs after this one.
		const frame = requestAnimationFrame(() => {
			if (!shell.current) return;
			const color = toHexColor(getComputedStyle(shell.current).backgroundColor);
			if (color) setWindowPageColor(color);
		});
		return () => cancelAnimationFrame(frame);
	}, [shell, theme]);
}
