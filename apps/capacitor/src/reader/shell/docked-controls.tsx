import { AutoScrollControls } from "./auto-scroll-controls";
import { PlaybackControls, type PlaybackControlsProps } from "./playback-controls";
import type { Playback } from "./use-playback";

type Props = Omit<PlaybackControlsProps, "voice"> & { playback: Playback };

/** What runs on its own over the view of words, auto-scroll or the voice, with its controls docked above the bar. */
export function DockedControls({ playback, ...props }: Props) {
	return (
		<>
			<AutoScrollControls autoScroll={playback.autoScroll} />
			<PlaybackControls voice={playback.voice} {...props} />
		</>
	);
}
