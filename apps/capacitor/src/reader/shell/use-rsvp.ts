import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RsvpViewHandle } from "@/pages/reader/rsvp-view";
import type { PositionController } from "../position/controller";
import { createRsvpBridge } from "./rsvp-bridge";
import type { Voice } from "./use-voice";

/**
 * RSVP on the new reader. It stops the voice, unless RSVP audio is on: then
 * the voice paces RSVP's words and holds the position while it is on.
 */
export function useRsvp(
	controller: PositionController | undefined,
	voice: Voice,
	beforeStart: RefObject<(() => void) | null>,
	{ isAudioOn, hasChapters }: { isAudioOn: boolean; hasChapters: boolean },
) {
	const handle = useRef<RsvpViewHandle | null>(null);
	const isPlayingNow = useRef(false);
	const { isOn: isVoiceOn, stop: stopVoice, pause: pauseVoice, toggle, status } = voice;
	const bridge = useMemo(
		() =>
			controller
				? createRsvpBridge(controller, isVoiceOn, {
						show: (word) => {
							handle.current?.showWord(word);
							handle.current?.pause();
						},
						isPlaying: () => isPlayingNow.current,
					})
				: null,
		[controller, isVoiceOn],
	);
	const [word, setWord] = useState<number | null>(null);
	const [isPlaying, setPlayingState] = useState(false);
	const setPlaying = useCallback((playing: boolean) => {
		isPlayingNow.current = playing;
		setPlayingState(playing);
	}, []);
	// A session outlives the reader by its grace period; it must not reopen under RSVP.
	useEffect(() => () => bridge?.exit(), [bridge]);
	useEffect(
		() =>
			controller?.subscribe((spoken, source) => {
				if (source !== "rsvp" && isVoiceOn()) handle.current?.followVoice(spoken);
			}),
		[controller, isVoiceOn],
	);

	const enter = useCallback(() => {
		if (!controller || !bridge) return;
		beforeStart.current?.();
		if (!isAudioOn) stopVoice();
		bridge.enter();
		setWord(controller.word());
	}, [controller, bridge, beforeStart, stopVoice, isAudioOn]);

	// The pause reports the word on screen, which the owner saves, before the
	// owner goes: RsvpView's unmount report after that is its old word. A voice
	// pauses instead, as on the classic reader; RSVP shows its word and reports nothing.
	const exit = useCallback(() => {
		if (status === "playing") pauseVoice();
		else if (!isVoiceOn()) handle.current?.pause();
		bridge?.exit();
		setWord(null);
		setPlaying(false);
	}, [bridge, status, pauseVoice, isVoiceOn, setPlaying]);

	const { setSleepTimer, speech, sleepTimer } = voice;
	const controls = useMemo(
		() => ({ status, toggle, stop: stopVoice, setSleepTimer, speech, sleepTimer }),
		[status, toggle, stopVoice, setSleepTimer, speech, sleepTimer],
	);
	const slot = useMemo(
		() =>
			word !== null && bridge
				? { word, bridge, handle, setPlaying, exit, voice: controls, isAudioOn, hasChapters }
				: null,
		[word, bridge, exit, controls, isAudioOn, hasChapters, setPlaying],
	);
	return { slot, isPlaying, enter, exit };
}

export type RsvpSlot = NonNullable<ReturnType<typeof useRsvp>["slot"]>;
