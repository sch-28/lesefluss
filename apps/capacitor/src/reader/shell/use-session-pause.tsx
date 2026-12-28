import { useRef, useState } from "react";
import { SessionPauseOverlay } from "@/pages/reader/session-pause-overlay";
import { useAmbienceBlock } from "@/services/ambience/use-ambience";
import type { Voice } from "./use-voice";

type PausableVoice = Pick<Voice, "status" | "pause" | "toggle">;

/** A two-finger tap or P pauses the sitting and a playing voice with it; the next tap, or the overlay, resumes both. */
export function useSessionPause() {
	const [paused, setPaused] = useState(false);
	const pausedRef = useRef(false);
	const voiceRef = useRef<PausableVoice | null>(null);
	const heldVoice = useRef(false);
	useAmbienceBlock("session-paused", paused);

	const resume = () => {
		const voice = voiceRef.current;
		// A voice stopped in between stays off.
		if (heldVoice.current && voice?.status === "paused") void voice.toggle();
		heldVoice.current = false;
		pausedRef.current = false;
		setPaused(false);
	};
	const toggle = () => {
		if (pausedRef.current) return resume();
		const voice = voiceRef.current;
		heldVoice.current = voice?.status === "playing";
		if (heldVoice.current) voice?.pause();
		pausedRef.current = true;
		setPaused(true);
	};
	const overlay = paused && <SessionPauseOverlay onResume={resume} />;
	return { paused, toggle, overlay, voiceRef };
}
