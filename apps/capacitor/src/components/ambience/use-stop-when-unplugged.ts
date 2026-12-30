import { useEffect, useRef } from "react";
import { useIsForeground } from "@/hooks/use-is-foreground";
import { useSavedAmbience } from "@/services/ambience/use-ambience";
import { subscribeNoisyAudio } from "@/services/noisy-audio";
import { useStartStop } from "./use-start-stop";

/** Unplugged headphones stop a running mix as a tap on Stop does, so it does not go on over the speaker. */
export function useStopWhenUnplugged() {
	const { isRunning } = useSavedAmbience();
	const isForeground = useIsForeground();
	const { stop } = useStartStop();
	const stopRef = useRef(stop);
	stopRef.current = stop;
	const isListening = isRunning && isForeground;
	useEffect(
		() => (isListening ? subscribeNoisyAudio(() => stopRef.current()) : undefined),
		[isListening],
	);
}
