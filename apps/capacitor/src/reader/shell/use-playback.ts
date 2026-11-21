import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RsvpViewHandle } from "@/pages/reader/rsvp-view";
import { queryHooks } from "@/services/db/hooks";
import { queries } from "@/services/db/queries";
import type { Decorations } from "../decorations/decorations";
import type { PositionController } from "../position/controller";
import { createRsvpBridge } from "./playback-bridges";
import type { RenderedBookProps } from "./use-reader-session";
import { useVoice } from "./use-voice";

export type Playback = ReturnType<typeof usePlayback>;

/**
 * RSVP and read aloud on the new reader. They own the position one at a time:
 * RSVP stops the voice, and the voice is not offered while RSVP is on.
 */
export function usePlayback(
	controller: PositionController | undefined,
	{ book, text, wordIndex, content }: RenderedBookProps,
	decorations: Decorations | null,
	onFurthestRead: (sessionId: string, word: number | null) => void,
) {
	const chapters = useMemo(() => queries.parseChapters(content.chapters), [content]);
	const cover = content.coverImage ?? null;
	const wpm = queryHooks.useSettings().data?.wpm;
	const beforeStart = useRef<(() => void) | null>(null);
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
	});
	const rsvpBridge = useMemo(
		() => (controller ? createRsvpBridge(controller) : null),
		[controller],
	);
	const rsvpHandle = useRef<RsvpViewHandle | null>(null);
	const [rsvpWord, setRsvpWord] = useState<number | null>(null);
	const [isRsvpPlaying, setRsvpPlaying] = useState(false);
	const stopVoice = voice.stop;
	// A session outlives the reader by its grace period; it must not reopen under RSVP.
	useEffect(() => () => rsvpBridge?.exit(), [rsvpBridge]);

	const enterRsvp = useCallback(() => {
		if (!controller || !rsvpBridge) return;
		beforeStart.current?.();
		stopVoice();
		rsvpBridge.enter();
		setRsvpWord(controller.word());
	}, [controller, rsvpBridge, stopVoice]);

	// The pause reports the word on screen, which the owner saves, before the
	// owner goes: RsvpView's unmount report after that is its old word.
	const exitRsvp = useCallback(() => {
		rsvpHandle.current?.pause();
		rsvpBridge?.exit();
		setRsvpWord(null);
		setRsvpPlaying(false);
	}, [rsvpBridge]);

	const rsvp = useMemo(
		() =>
			rsvpWord !== null && rsvpBridge
				? {
						word: rsvpWord,
						bridge: rsvpBridge,
						handle: rsvpHandle,
						setPlaying: setRsvpPlaying,
						exit: exitRsvp,
					}
				: null,
		[rsvpWord, rsvpBridge, exitRsvp],
	);
	return { voice, rsvp, isRsvpPlaying, wpm, enterRsvp, exitRsvp, beforeStart };
}

export type RsvpSlot = NonNullable<Playback["rsvp"]>;
