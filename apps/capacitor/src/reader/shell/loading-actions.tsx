import { IconButton } from "@lesefluss/ui/icon-button";
import { AudioWaveform, Bookmark, Headphones, MoreHorizontal, Pen, Zap } from "lucide-react";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import type { HeaderProps } from "./reader-header";

/** The loaded header's icons held disabled in their places. */
export function LoadingActions({
	isPages,
	fold: { isNarrow, isTight },
}: { isPages: boolean } & Pick<HeaderProps, "fold">) {
	return (
		<>
			<IconButton aria-label="Appearance" disabled>
				<span aria-hidden className="font-semibold text-base leading-none">
					Aa
				</span>
			</IconButton>
			{isPages && (
				<IconButton aria-label="Draw on pages" disabled>
					<Pen />
				</IconButton>
			)}
			{!isPages && IS_READ_ALOUD_SUPPORTED && !isNarrow && (
				<IconButton aria-label="Listen" disabled>
					<Headphones />
				</IconButton>
			)}
			{!isNarrow && (
				<IconButton aria-label="Ambient sound" disabled>
					<AudioWaveform />
				</IconButton>
			)}
			{!isPages && !isTight && (
				<IconButton aria-label="Switch to RSVP reader" disabled>
					<Zap />
				</IconButton>
			)}
			{(isPages || !isNarrow) && (
				<IconButton aria-label="Bookmark" disabled>
					<Bookmark />
				</IconButton>
			)}
			<IconButton aria-label="More" disabled>
				<MoreHorizontal />
			</IconButton>
		</>
	);
}
