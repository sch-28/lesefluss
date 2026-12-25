import { tokenizerVersionOf, type WordIndex } from "@lesefluss/core";
import { memo, useCallback, useLayoutEffect } from "react";
import { type TextAlign, useReaderFont } from "@/hooks/use-appearance-settings";
import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import RsvpView from "@/pages/reader/rsvp-view";
import { queryHooks } from "@/services/db/hooks";
import type { BookModel } from "../model/book-model";
import { openBookLink } from "./book-taps";
import { useRsvpSettings } from "./rsvp-settings";
import type { RsvpSlot } from "./use-rsvp";
import { useRsvpAudio } from "./use-rsvp-audio";

type Props = {
	text: string;
	wordIndex: WordIndex;
	tokenizerVersion: number | null;
	language: string | null;
	rsvp: RsvpSlot;
	fontSize: number;
	isSessionPaused: boolean;
	textAlign: TextAlign;
	model: BookModel | undefined;
	/** Must be stable: RsvpMode is memoized. */
	onLookup(word: string): void;
	/** After RSVP ran out and handed back to the layout. */
	onFinished(): void;
};

/** The web link over `word`; RsvpView's context opens a tapped one. */
export function webLinkAt(
	{ text, markup, wordChars }: BookModel,
	word: number,
): string | undefined {
	const start = wordChars[word];
	let end = start;
	while (end < text.length && !/\s/.test(text[end])) end++;
	for (const mark of markup.marks) {
		if (mark.type === "link" && mark.start < end && start < mark.end) return mark.href;
	}
	return undefined;
}

/**
 * The RSVP view on the book's canonical words; its reports go to the
 * controller's RSVP owner. Memoized with stable props: a save re-renders the
 * reader, and that render must not reach the word on screen.
 */
export const RsvpMode = memo(function RsvpMode({ rsvp, onFinished, ...props }: Props) {
	const { bridge, handle } = rsvp;
	const { data: settings } = queryHooks.useSettings();
	const contextFont = useReaderFont(settings) ?? undefined;
	const { updateSetting } = useAutoSaveSettings();
	const rsvpSettings = useRsvpSettings();
	const changeWpm = useCallback((wpm: number) => updateSetting("wpm", wpm), [updateSetting]);
	const { audio, sheets } = useRsvpAudio(rsvp, props.language);

	// Leaving the reader mid-play: the engine reports its word only every 2 s,
	// so pausing it here hands the latest word over before the session's leave
	// flushes (layout cleanups run before the passive one that leaves).
	useLayoutEffect(() => {
		const view = handle.current;
		return () => view?.pause();
	}, [handle]);

	return (
		<div className="lf-rsvp absolute inset-0" data-testid="reader-rsvp">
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
				onLookup={props.onLookup}
				bookWordIndex={props.wordIndex}
				tokenizerVersion={tokenizerVersionOf(props.tokenizerVersion)}
				isSessionPaused={props.isSessionPaused}
				audio={audio}
				onPlayingChange={rsvp.setPlaying}
				linkHrefAt={(word) => props.model && webLinkAt(props.model, word)}
				onLinkTap={openBookLink}
				contextFontFamily={contextFont}
				contextHyphenation={settings?.readerHyphenation}
				contextTextAlign={props.textAlign}
			/>
			{sheets}
		</div>
	);
});
