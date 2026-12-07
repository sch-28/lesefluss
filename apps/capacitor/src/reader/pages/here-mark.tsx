import { tokenizerVersionOf } from "@lesefluss/core";
import { useEffect, useState } from "react";
import { log } from "@/utils/log";
import type { PageLine } from "./page-content";
import type { PageRenderer } from "./page-renderer";
import { lineOfWord } from "./pdf-lines";

/** The saved word to point at, as its place among the page's words; a new object marks again. */
export type HereWord = { nth: number; tokenizerVersion: number | null };

const SHOWN_MS = 2000;

/** A short "you are here" bar beside the line that holds the saved word; it fades only where motion is allowed. */
export function HereMark({
	renderer,
	index,
	here,
}: {
	renderer: PageRenderer;
	index: number;
	here: HereWord;
}) {
	const [mark, setMark] = useState<{ line: PageLine; isShown: boolean } | null>(null);
	useEffect(() => {
		setMark(null);
		if (!renderer.textLines) return;
		let isLive = true;
		let hide: ReturnType<typeof setTimeout> | undefined;
		renderer.textLines(index).then(
			(lines) => {
				const line = lineOfWord(lines, here.nth, tokenizerVersionOf(here.tokenizerVersion));
				if (!isLive || !line) return;
				setMark({ line, isShown: true });
				hide = setTimeout(() => setMark({ line, isShown: false }), SHOWN_MS);
			},
			(err) => log.warn("page-view", "the page's lines could not be read:", err),
		);
		return () => {
			isLive = false;
			clearTimeout(hide);
		};
	}, [renderer, index, here]);
	if (!mark) return null;
	const { line, isShown } = mark;
	return (
		<div
			aria-hidden
			data-testid="page-here-mark"
			data-shown={isShown}
			className={`absolute -left-2 w-1 rounded-full bg-primary motion-safe:transition-opacity motion-safe:duration-300 ${isShown ? "opacity-100" : "opacity-0"}`}
			style={{ top: `${line.top * 100}%`, height: `${(line.bottom - line.top) * 100}%` }}
		/>
	);
}
