import { cn } from "@lesefluss/ui/utils";
import type { HTMLAttributes, ReactNode, Ref } from "react";
import { ScrubBubble } from "@/pages/reader/scrub-bubble";
import { formatPercent } from "@/utils/format-percent";
import { BottomBand } from "./bottom-band";
import type { ProgressExtras } from "./progress-label";
import { ProgressSlider } from "./progress-slider";

type TrackProps = {
	/** The drag target's chapter and percent while a drag or a tap shows it. */
	bubble: { chapterTitle: string | undefined; pct: number } | null;
	extras: ProgressExtras;
	isResting: boolean;
	browseAnchor: number | null;
	bookmarks: readonly { id: string; word: number }[];
	pctOf: (word: number) => number;
	slider: { pct: number; chapterTitle: string | undefined; word: number; total: number };
	chapterStarts: readonly number[];
	onJump: (word: number) => void;
};

/** The scrub bar's track: bubble, markers, the browse anchor and bookmark ticks around the slider. */
export function ScrubTrack({
	bubble,
	extras,
	isResting,
	browseAnchor,
	bookmarks,
	pctOf,
	...rest
}: TrackProps) {
	const { pct, chapterTitle, word, total } = rest.slider;
	return (
		<>
			{bubble && <ScrubBubble chapterTitle={bubble.chapterTitle} pct={bubble.pct} />}
			{extras.markers(isResting)}
			<div className="reader-browse-anchor-row reader-browse-anchor-row--flush" aria-hidden>
				{browseAnchor !== null && (
					<div className="reader-browse-anchor" style={{ left: `${pctOf(browseAnchor)}%` }} />
				)}
				{bookmarks.map(({ id, word }) => (
					<div key={id} className="reader-bookmark-tick" style={{ left: `${pctOf(word)}%` }} />
				))}
			</div>
			<ProgressSlider
				pct={pct}
				valueText={chapterTitle ? `${formatPercent(pct)}, ${chapterTitle}` : formatPercent(pct)}
				word={word}
				total={total}
				chapterStarts={rest.chapterStarts}
				onJump={rest.onJump}
			/>
			{extras.ticks}
		</>
	);
}

type FrameProps = {
	isWide: boolean;
	isResting: boolean;
	/** The drag handlers: on the whole bar on a phone, on the centre track of a wide band. */
	pointer: HTMLAttributes<HTMLDivElement> & { ref: Ref<HTMLDivElement> };
	track: ReactNode;
	label: ReactNode;
	chapter: ReactNode;
	/** Lies over the whole bar, e.g. the browse row while browsing in Page view. */
	overlay?: ReactNode;
};

/** The bar around the track: a phone's two-line label under it, or a `BottomBand` across a wide window. */
export function ScrubFrame({
	isWide,
	isResting,
	pointer,
	track,
	label,
	chapter,
	overlay = null,
}: FrameProps) {
	return (
		<div
			{...(isWide ? {} : pointer)}
			className={cn(
				"reader-progress-bar lf-scrub-bar",
				isWide && "reader-progress-bar--window",
				isResting && "reader-progress-bar--resting",
			)}
			style={{ position: "relative", width: "100%" }}
			data-testid="reader-scrub-bar"
			data-toast-clear={isResting ? undefined : ""}
		>
			{isWide ? (
				<BottomBand
					left={chapter}
					center={
						<div className="reader-bottom-band-track" {...pointer}>
							{track}
						</div>
					}
					right={label}
				/>
			) : (
				<>
					{track}
					<div className="reader-progress-label reader-progress-label--two-lines">
						{label}
						{chapter}
					</div>
				</>
			)}
			{overlay}
		</div>
	);
}
