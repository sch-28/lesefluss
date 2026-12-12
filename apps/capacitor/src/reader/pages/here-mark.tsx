import { useEffect, useState } from "react";
import type { PageRect } from "./page-content";
import type { PageText } from "./page-text";
import { rotatedRect } from "./rotated-renderer";

/** The saved word to point at, as its place among the page's words; a new object marks again. */
export type HereWord = { nth: number; tokenizerVersion: number | null };

const SHOWN_MS = 2000;
/** The bar sits just off the page's edge, beside the word's line. */
const BAR_X = -0.016;
const BAR_WIDTH = 0.008;

/** A short "you are here" bar beside the line that holds the saved word; it fades only where motion is allowed. */
export function HereMark({ text, index, here }: { text: PageText; index: number; here: HereWord }) {
	const [mark, setMark] = useState<{ rect: PageRect; isShown: boolean } | null>(null);
	useEffect(() => {
		setMark(null);
		let isLive = true;
		let hide: ReturnType<typeof setTimeout> | undefined;
		void text.load(index).then((words) => {
			const word = words.find(({ nth }) => nth.start <= here.nth && here.nth < nth.end);
			const line = word?.rects[0];
			if (!isLive || !line) return;
			const bar = { x: BAR_X, y: line.y, width: BAR_WIDTH, height: line.height };
			const rect = rotatedRect(bar, text.rotation);
			setMark({ rect, isShown: true });
			hide = setTimeout(() => setMark({ rect, isShown: false }), SHOWN_MS);
		});
		return () => {
			isLive = false;
			clearTimeout(hide);
		};
	}, [text, index, here]);
	if (!mark) return null;
	const { rect, isShown } = mark;
	return (
		<div
			aria-hidden
			data-testid="page-here-mark"
			data-shown={isShown}
			className={`absolute rounded-full bg-primary motion-safe:transition-opacity motion-safe:duration-300 ${isShown ? "opacity-100" : "opacity-0"}`}
			style={{
				left: `${rect.x * 100}%`,
				top: `${rect.y * 100}%`,
				width: `${rect.width * 100}%`,
				height: `${rect.height * 100}%`,
			}}
		/>
	);
}
