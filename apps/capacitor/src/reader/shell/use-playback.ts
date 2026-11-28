import { DEFAULT_SETTINGS } from "@lesefluss/core";
import { useMemo, useRef } from "react";
import { queryHooks } from "@/services/db/hooks";
import { queries } from "@/services/db/queries";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import type { Decorations } from "../decorations/decorations";
import type { PositionController } from "../position/controller";
import type { RenderedBookProps } from "./use-reader-session";
import { useRsvp } from "./use-rsvp";
import { useVoice } from "./use-voice";

export type Playback = ReturnType<typeof usePlayback>;

/** RSVP and read aloud on the new reader. */
export function usePlayback(
	controller: PositionController | undefined,
	{ book, text, wordIndex, content }: RenderedBookProps,
	decorations: Decorations | null,
	onFurthestRead: (sessionId: string, word: number | null) => void,
) {
	const chapters = useMemo(() => queries.parseChapters(content.chapters), [content]);
	const cover = content.coverImage ?? null;
	const settings = queryHooks.useSettings().data;
	const wpm = settings?.wpm;
	const isAudioOn = IS_READ_ALOUD_SUPPORTED && (settings?.rsvpAudio ?? DEFAULT_SETTINGS.RSVP_AUDIO);
	const beforeStart = useRef<(() => void) | null>(null);
	const inRsvp = useRef(false);
	const voice = useVoice({
		book,
		text,
		wordIndex,
		chapters,
		cover,
		controller,
		decorations,
		onFurthestRead,
		beforeStart: () => beforeStart.current?.(),
		inRsvp: () => inRsvp.current,
	});
	const rsvp = useRsvp(controller, voice, beforeStart, {
		isAudioOn,
		hasChapters: chapters.length > 0,
	});
	inRsvp.current = rsvp.slot !== null;
	return {
		voice,
		rsvp: rsvp.slot,
		isRsvpPlaying: rsvp.isPlaying,
		wpm,
		enterRsvp: rsvp.enter,
		exitRsvp: rsvp.exit,
		beforeStart,
	};
}
