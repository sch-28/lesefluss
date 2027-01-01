import { pushLastResortBackHandler } from "@lesefluss/ui/overlay-back";
import { cn } from "@lesefluss/ui/utils";
import { type ReactNode, useEffect } from "react";
import { hasOpenOverlay } from "@/commands/guard";
import {
	isFullscreenSupported,
	useFullscreen,
	useRevealOnHover,
} from "@/pages/reader/use-fullscreen";
import type { BarCues } from "./bar-cues";
import { useBarShown } from "./use-bar-shown";
import type { Playback } from "./use-playback";

const PORTRAIT_QUERY = "(orientation: portrait)";

export type ReaderFullscreen = {
	isOn: boolean;
	hidesHeader: boolean;
	/** Touch: a tap brought the bars, and the header with them; RSVP takes every tap, so there it stays. */
	isTapShown: boolean;
	toggle: () => void;
	exit: () => void;
};

/** Fullscreen: leaving it, by any way, pauses RSVP. Android back leaves it before the book. */
export function useReaderFullscreen(
	playback: Pick<Playback, "rsvp">,
	cues: BarCues | null,
): ReaderFullscreen | null {
	const screen = useFullscreen({ onExit: () => playback.rsvp?.handle.current?.pause() });
	const { isFullscreen, hidesHeader, toggle, exit } = screen;
	const [isBarShown] = useBarShown(screen.revealsOnTap ? cues : null);
	useEffect(() => {
		if (!isFullscreen || !isFullscreenSupported()) return;
		const hide = () => cues?.cue("hide");
		hide();
		// A rotation relays the page out and may bring the bars; fullscreen stays as it was.
		const orientation = window.matchMedia?.(PORTRAIT_QUERY);
		orientation?.addEventListener("change", hide);
		const popBack = pushLastResortBackHandler(() => {
			exit();
			return true;
		});
		return () => {
			orientation?.removeEventListener("change", hide);
			popBack();
		};
	}, [isFullscreen, exit, cues]);
	if (!isFullscreenSupported()) return null;
	const hides = hidesHeader && !(screen.revealsOnTap && playback.rsvp);
	return { isOn: isFullscreen, hidesHeader: hides, isTapShown: hides && isBarShown, toggle, exit };
}

type FrameProps = {
	fullscreen: ReaderFullscreen | null;
	/** The side pane's width: the header over the text leaves the pane's own controls free. */
	paneRoomPx?: number;
	children: ReactNode;
};

/** In fullscreen the header lies over the text: it slides in at the top edge, or with the bars on touch. */
export function FullscreenFrame({ fullscreen, paneRoomPx = 0, children }: FrameProps) {
	const isOn = !!fullscreen?.hidesHeader;
	const reveal = useRevealOnHover(isOn, hasOpenOverlay);
	const isRevealed = reveal.isRevealed || !!fullscreen?.isTapShown;
	return (
		<>
			{isOn && (
				<div
					className="fixed inset-x-0 top-0 z-40 h-2"
					style={{ right: paneRoomPx }}
					onPointerEnter={reveal.reveal}
					onPointerLeave={reveal.hideSoon}
					aria-hidden
					data-testid="fullscreen-reveal-zone"
				/>
			)}
			<div
				className={cn(
					"contents",
					isOn &&
						"fixed inset-x-0 top-0 z-40 block shadow-lg transition-transform duration-200 focus-within:translate-y-0 motion-reduce:transition-none",
					isOn && !isRevealed && "-translate-y-full",
				)}
				style={isOn ? { right: paneRoomPx } : undefined}
				onPointerEnter={isOn ? reveal.reveal : undefined}
				onPointerLeave={isOn ? reveal.hideSoon : undefined}
				data-testid={isOn ? "fullscreen-header" : undefined}
			>
				{children}
			</div>
		</>
	);
}
