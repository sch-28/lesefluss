import { useEffect } from "react";
import type { ReaderSession } from "./reader-session";

/** Registering again as the Quick RSVP window starts or stops decides a device move that waited on it. */
export function usePlayingElsewhere(
	session: ReaderSession | null,
	isPlayingNow: () => boolean,
	isPlaying: boolean,
): void {
	// biome-ignore lint/correctness/useExhaustiveDependencies: isPlaying is the re-registration trigger
	useEffect(() => session?.setIsPlayingElsewhere(isPlayingNow), [session, isPlayingNow, isPlaying]);
}
