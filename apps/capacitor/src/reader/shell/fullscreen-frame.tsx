import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import type { ReactNode } from "react";
import { hasOpenOverlay } from "@/commands/guard";
import { KeyChips } from "@/components/command-palette";
import {
	isFullscreenSupported,
	useFullscreen,
	useRevealOnHover,
} from "@/pages/reader/use-fullscreen";
import type { Playback } from "./use-playback";

export type ReaderFullscreen = { isOn: boolean; toggle: () => void; exit: () => void };

/** The classic reader's fullscreen: leaving it, by any way, pauses RSVP. */
export function useReaderFullscreen(playback: Playback): ReaderFullscreen | null {
	const screen = useFullscreen({ onExit: () => playback.rsvp?.handle.current?.pause() });
	if (!isFullscreenSupported()) return null;
	return { isOn: screen.isFullscreen, toggle: screen.toggle, exit: screen.exit };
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
	const isOn = !!fullscreen?.isOn;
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

export function LeaveFullscreenButton({
	fullscreen,
}: {
	fullscreen: { isOn: boolean; toggle: () => void } | null;
}) {
	if (!fullscreen?.isOn) return null;
	return (
		<Button variant="outline" size="sm" onClick={fullscreen.toggle} className="mx-1 gap-2">
			Leave fullscreen
			<KeyChips spec="f" />
		</Button>
	);
}
