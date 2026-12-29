import { Button } from "@lesefluss/ui/button";
import { Stepper } from "@lesefluss/ui/stepper";
import { cn } from "@lesefluss/ui/utils";
import {
	AudioLines,
	BookOpen,
	Moon,
	Pause,
	Play,
	SkipBack,
	SkipForward,
	Undo2,
	X,
} from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import type { SleepTimer } from "../../services/tts";
import type { ReadAloudStatus } from "./use-read-aloud";
import { steppedWpm, TTS_WPM_RANGE } from "./wpm";

interface Props {
	status: ReadAloudStatus;
	wpm: number;
	/** What the voice actually manages, once measured; it can trail the target at the engine's limits. */
	measuredWpm: number | null;
	sleepTimer: SleepTimer;
	isFollowing: boolean;
	onTogglePlay: () => void;
	onSkip: (direction: 1 | -1) => void;
	onWpmChange: (wpm: number) => void;
	onOpenSleepTimer: () => void;
	onOpenVoice: () => void;
	onStop: () => void;
	onBackToVoice: () => void;
	onReadFromView: () => void;
	className?: string;
}

const stopPropagation = (e: React.PointerEvent) => e.stopPropagation();

export function ReadAloudControls({
	status,
	wpm,
	measuredWpm,
	sleepTimer,
	isFollowing,
	onTogglePlay,
	onSkip,
	onWpmChange,
	onOpenSleepTimer,
	onOpenVoice,
	onStop,
	onBackToVoice,
	onReadFromView,
	className,
}: Props) {
	const isPlaying = status === "playing";
	const sleepLabel = useSleepLabel(sleepTimer);
	return (
		// No onClick: React would give the div a native onclick, a fake clickable node.
		<div
			className={cn("read-aloud-controls", className)}
			data-toast-clear
			onPointerDown={stopPropagation}
		>
			{!isFollowing && (
				<fieldset className="read-aloud-detached" aria-label="Not following the voice">
					<button type="button" onClick={onBackToVoice}>
						<Undo2 aria-hidden />
						<span>Back to voice</span>
					</button>
					<span className="reader-browse-bar-divider" aria-hidden />
					<button type="button" onClick={onReadFromView}>
						<BookOpen aria-hidden />
						<span>Listen from here</span>
					</button>
				</fieldset>
			)}
			<div className="rsvp-controls-row">
				<Button
					variant="ghost"
					size="icon"
					onClick={onOpenSleepTimer}
					aria-label={sleepLabel ? `Sleep timer, ${sleepLabel}` : "Sleep timer"}
					// ui-rules-allow: off-grid-spacing -- fixed px, as grown padding pushes the row out of the dock on a 320px phone
					className={cn(sleepLabel && "w-auto gap-[4px] px-[8px] text-primary")}
				>
					<Moon />
					{sleepLabel && <span className="text-xs tabular-nums">{sleepLabel}</span>}
				</Button>
				<Button
					variant="ghost"
					size="icon"
					onClick={() => onSkip(-1)}
					aria-label="Previous sentence"
				>
					<SkipBack />
				</Button>
				<button
					type="button"
					className="rsvp-playpause"
					onClick={onTogglePlay}
					aria-label={isPlaying ? "Pause listening" : "Resume listening"}
				>
					{isPlaying ? <Pause className="size-6" /> : <Play className="size-6" />}
				</button>
				<Button variant="ghost" size="icon" onClick={() => onSkip(1)} aria-label="Next sentence">
					<SkipForward />
				</Button>
				<Button variant="ghost" size="icon" onClick={onStop} aria-label="Stop listening">
					<X />
				</Button>
			</div>
			<div className="rsvp-wpm-stepper">
				<Stepper
					label="Voice speed"
					className="border-0 text-(--reading-text)"
					valueClassName="min-w-[6ch] font-normal"
					canDecrement={wpm > TTS_WPM_RANGE.min}
					canIncrement={wpm < TTS_WPM_RANGE.max}
					onDecrement={() => onWpmChange(steppedWpm(wpm, TTS_WPM_RANGE, -1))}
					onIncrement={() => onWpmChange(steppedWpm(wpm, TTS_WPM_RANGE, 1))}
					value={
						<span className="read-aloud-wpm">
							<span className="rsvp-wpm-value">{wpm}</span>
							<span className="rsvp-wpm-label">
								{measuredWpm !== null && Math.abs(measuredWpm - wpm) >= TTS_WPM_RANGE.step
									? `now ${measuredWpm}`
									: "wpm"}
							</span>
						</span>
					}
				/>
				<Button variant="ghost" size="icon" onClick={onOpenVoice} aria-label="Voice">
					<AudioLines />
				</Button>
			</div>
		</div>
	);
}

/** "12m" while a timed sleep runs, "ch." until the chapter ends, null when off. */
function useSleepLabel({ endsAt, isAtChapterEnd }: SleepTimer): string | null {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (endsAt === null) return;
		setNow(Date.now());
		const tick = setInterval(() => setNow(Date.now()), 15_000);
		return () => clearInterval(tick);
	}, [endsAt]);
	if (isAtChapterEnd) return "ch.";
	if (endsAt === null) return null;
	return `${Math.max(1, Math.ceil((endsAt - now) / 60_000))}m`;
}
