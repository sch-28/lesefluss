import { Button } from "@lesefluss/ui/button";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import type { Playback } from "./use-playback";

export function PlaybackControls({ playback }: { playback: Playback }) {
	const { voice, rsvp } = playback;
	if (rsvp)
		return (
			<>
				<Button variant="outline" onClick={() => rsvp.handle.current?.togglePlayPause()}>
					{playback.isRsvpPlaying ? "Pause" : "Play"}
				</Button>
				<Button variant="outline" onClick={playback.exitRsvp}>
					Exit RSVP
				</Button>
			</>
		);
	return (
		<>
			<Button variant="outline" onClick={playback.enterRsvp}>
				RSVP
			</Button>
			{IS_READ_ALOUD_SUPPORTED && (
				<Button variant="outline" onClick={() => void voice.toggle()}>
					{voice.status === "playing" ? "Pause reading" : "Listen"}
				</Button>
			)}
			{voice.status !== "off" && (
				<Button variant="outline" onClick={voice.stop}>
					Stop
				</Button>
			)}
		</>
	);
}
