import type React from "react";
import { useEffect, useRef } from "react";
import { progressKeyTarget } from "./progress-keys";
import { markTabFocus } from "./tab-focus";

type Props = {
	pct: number;
	/** Read out with the value, e.g. "42%, Chapter 3". */
	valueText: string;
	word: number;
	total: number;
	chapterStarts: readonly number[];
	/** A key's target, taken as a drag's release takes it. */
	onJump: (word: number) => void;
};

/** The progress bar's track as a slider the keyboard moves. */
export function ProgressSlider({ pct, valueText, word, total, chapterStarts, onJump }: Props) {
	const trackRef = useRef<HTMLDivElement>(null);
	useEffect(() => (trackRef.current ? markTabFocus(trackRef.current) : undefined), []);
	const onKeyDown = (e: React.KeyboardEvent) => {
		// A tap focuses the track too; a page turner's arrow after it must still turn the page.
		if (trackRef.current?.dataset.tabFocus === undefined) return;
		const to = progressKeyTarget(e.key, word, total, chapterStarts);
		if (to === null || e.altKey || e.ctrlKey || e.metaKey) return;
		// Prevented, the app's paging shortcuts leave the key to the slider.
		e.preventDefault();
		onJump(to);
	};
	return (
		<div
			ref={trackRef}
			className="reader-progress-fill-track"
			aria-label="Reading progress"
			role="slider"
			tabIndex={0}
			aria-valuenow={Math.round(pct)}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuetext={valueText}
			onKeyDown={onKeyDown}
		>
			<div className="reader-progress-fill" style={{ width: `${pct}%` }} />
		</div>
	);
}
