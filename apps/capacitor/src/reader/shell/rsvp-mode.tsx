import {
	DEFAULT_SETTINGS,
	type RsvpSettings,
	tokenizerVersionOf,
	type WordIndex,
} from "@lesefluss/core";
import { memo, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { readerFontFamilyFor } from "@/hooks/use-appearance-settings";
import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import DictionaryModal from "@/pages/reader/dictionary-modal";
import RsvpView from "@/pages/reader/rsvp-view";
import { queryHooks } from "@/services/db/hooks";
import type { RsvpSlot } from "./use-playback";

type Props = {
	text: string;
	wordIndex: WordIndex;
	tokenizerVersion: number | null;
	language: string | null;
	rsvp: RsvpSlot;
	fontSize: number;
	isSessionPaused: boolean;
	/** After RSVP ran out and handed back to the layout. */
	onFinished(): void;
};

/**
 * The legacy RSVP view on the book's canonical words; its reports go to the
 * controller's RSVP owner. Memoized with stable props: a save re-renders the
 * reader, and that render must not reach the word on screen.
 */
export const RsvpMode = memo(function RsvpMode({ rsvp, onFinished, ...props }: Props) {
	const { bridge, handle } = rsvp;
	const { data: settings } = queryHooks.useSettings();
	const { updateSetting } = useAutoSaveSettings();
	const rsvpSettings = useMemo<RsvpSettings>(
		() => ({
			wpm: settings?.wpm ?? DEFAULT_SETTINGS.WPM,
			delayComma: settings?.delayComma ?? DEFAULT_SETTINGS.DELAY_COMMA,
			delayPeriod: settings?.delayPeriod ?? DEFAULT_SETTINGS.DELAY_PERIOD,
			accelStart: settings?.accelStart ?? DEFAULT_SETTINGS.ACCEL_START,
			accelRate: settings?.accelRate ?? DEFAULT_SETTINGS.ACCEL_RATE,
			xOffset: settings?.xOffset ?? DEFAULT_SETTINGS.X_OFFSET,
			focalLetterColor: settings?.focalLetterColor ?? DEFAULT_SETTINGS.FOCAL_LETTER_COLOR,
		}),
		[settings],
	);
	const changeWpm = useCallback((wpm: number) => updateSetting("wpm", wpm), [updateSetting]);
	const [lookup, setLookup] = useState<string | null>(null);

	// Leaving the reader mid-play: the engine reports its word only every 2 s,
	// so pausing it here hands the latest word over before the session's leave
	// flushes (layout cleanups run before the passive one that leaves).
	useLayoutEffect(() => {
		const view = handle.current;
		return () => view?.pause();
	}, [handle]);

	return (
		<div className="absolute inset-0" data-testid="labs-rsvp">
			<RsvpView
				ref={handle}
				content={props.text}
				initialWord={rsvp.word}
				settings={rsvpSettings}
				fontSize={props.fontSize}
				onPositionChange={bridge.report}
				onFinished={() => {
					rsvp.exit();
					onFinished();
				}}
				onWpmChange={changeWpm}
				onLookup={setLookup}
				bookWordIndex={props.wordIndex}
				tokenizerVersion={tokenizerVersionOf(props.tokenizerVersion)}
				isSessionPaused={props.isSessionPaused}
				onPlayingChange={rsvp.setPlaying}
				contextFontFamily={readerFontFamilyFor(settings?.readerFontFamily)}
			/>
			<DictionaryModal word={lookup} lang={props.language} onClose={() => setLookup(null)} />
		</div>
	);
});
