import { cn } from "@lesefluss/ui/utils";
import type { ReactNode } from "react";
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

/** The classic reader's fullscreen: leaving it, by any way, pauses RSVP. */
export function useReaderFullscreen(playback: Pick<Playback, "rsvp">): ReaderFullscreen | null {
	const screen = useFullscreen({ onExit: () => playback.rsvp?.handle.current?.pause() });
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
 * is at the top edge or on it, as on the classic reader.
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
