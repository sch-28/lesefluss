import { pushLastResortBackHandler } from "@lesefluss/ui/overlay-back";
import { cn } from "@lesefluss/ui/utils";
import { type ReactNode, useEffect } from "react";
import { hasOpenOverlay } from "@/commands/guard";
import {
	isFullscreenSupported,
	useFullscreen,
	useRevealOnHover,
} from "@/pages/reader/use-fullscreen";
import type { Playback } from "./use-playback";

export type ReaderFullscreen = {
	isOn: boolean;
	hidesHeader: boolean;
	toggle: () => void;
	exit: () => void;
};

/** Fullscreen: leaving it, by any way, pauses RSVP. Android back leaves it before the book. */
export function useReaderFullscreen(playback: Pick<Playback, "rsvp">): ReaderFullscreen | null {
	const screen = useFullscreen({ onExit: () => playback.rsvp?.handle.current?.pause() });
	const { isFullscreen, exit } = screen;
	useEffect(() => {
		if (!isFullscreen || !isFullscreenSupported()) return;
		return pushLastResortBackHandler(() => {
			exit();
			return true;
		});
	}, [isFullscreen, exit]);
	if (!isFullscreenSupported()) return null;
	return {
		isOn: screen.isFullscreen,
		hidesHeader: screen.hidesHeader,
		toggle: screen.toggle,
		exit: screen.exit,
	};
}

/**
 * In fullscreen the header lies over the text and slides in while the pointer
 * is at the top edge or on it.
 */
export function FullscreenFrame({
	fullscreen,
	children,
}: {
	fullscreen: ReaderFullscreen | null;
	children: ReactNode;
}) {
	const isOn = !!fullscreen?.hidesHeader;
	const reveal = useRevealOnHover(isOn, hasOpenOverlay);
	return (
		<>
			{isOn && (
				<div
					className="fixed inset-x-0 top-0 z-40 h-2"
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
					isOn && !reveal.isRevealed && "-translate-y-full",
				)}
				onPointerEnter={isOn ? reveal.reveal : undefined}
				onPointerLeave={isOn ? reveal.hideSoon : undefined}
				data-testid={isOn ? "fullscreen-header" : undefined}
			>
				{children}
			</div>
		</>
	);
}
