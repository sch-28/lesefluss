import { Button } from "@lesefluss/ui/button";
import { listenLabel } from "./reader-header-actions";
import type { Playback } from "./use-playback";

/** The voice's pause and stop over the text, above the progress bar, while it reads; RSVP plays from its own centre control. */
export function PlaybackControls({ playback }: { playback: Playback }) {
	const { voice } = playback;
	if (voice.status === "off") return null;
	return (
		<div className="pointer-events-none absolute inset-x-0 bottom-full mb-4 flex justify-center gap-2 *:pointer-events-auto">
			<Button variant="outline" className="bg-background" onClick={() => void voice.toggle()}>
				{listenLabel(playback)}
			</Button>
			<Button variant="outline" className="bg-background" onClick={voice.stop}>
				Stop
			</Button>
		</div>
	);
}
