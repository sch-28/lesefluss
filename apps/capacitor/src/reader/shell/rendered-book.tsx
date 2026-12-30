import { useMemo, useRef, useState } from "react";
import { useHighlightShareSheet } from "@/components/share-card/highlight-share-sheet";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { useElementWidth } from "@/hooks/use-element-width";
import { useReadingSession } from "@/pages/reader/use-reading-session";
import type { ShownSelection, WordSelection } from "../input/selection";
import { useBookAnchors } from "./book-anchors";
import { useBookTaps } from "./book-taps";
import { ListenHint } from "./listen-hint";
import { outlineOfModel } from "./outline";
import { MiniBanner, useQuickRsvp } from "./quick-rsvp";
import { ReaderChrome } from "./reader-chrome";
import { useReaderDiscussion } from "./reader-discussion";
import { RsvpMode } from "./rsvp-mode";
import { SelectionBar } from "./selection-bar";
import { type AnnotationTap, useAnnotationTaps } from "./use-annotation-taps";
import { useChapterNav } from "./use-chapter-nav";
import { useDecorationData } from "./use-decoration-data";
import { type JumpRequest, useJumpStart } from "./use-jump-start";
import { useLayoutView } from "./use-layout-view";
import { useOverlayData } from "./use-overlay-data";
import { usePlayback } from "./use-playback";
import { type RenderedBookProps, useReaderSession } from "./use-reader-session";
import { useReadingRuler } from "./use-reading-ruler";
import { type RsvpRequest, useRsvpStart } from "./use-rsvp-start";
import { useSessionFeed } from "./use-session-feed";
import { useSessionPause } from "./use-session-pause";
import { useTypography } from "./use-typography";
import { useVolumeKeys } from "./use-volume-keys";
import { useWordTap } from "./use-word-tap";

/** React renders only the frame. The section DOM and the position belong to the book's session outside React. */
export function RenderedBook({
	rsvpRequest,
	jumpRequest,
	...props
}: RenderedBookProps & { rsvpRequest: RsvpRequest; jumpRequest?: JumpRequest }) {
	const hostRef = useRef<HTMLDivElement>(null);
	const readerWidth = useElementWidth(hostRef);
	const appearance = useAppearanceSettings();
	const { paginationStyle, pageTurnAnimation, pageTurnStyle, fontSize, margin, readingRuler } =
		appearance;
	const session = useReaderSession(props);
	const outline = useMemo(() => session && outlineOfModel(session.renderer.model), [session]);
	const [browsing, setBrowsing] = useState(false);
	const pause = useSessionPause();
	const [selected, setSelected] = useState<ShownSelection | null>(null);
	const tapRef = useRef<(tap: AnnotationTap) => boolean>(() => false);
	const highlightRef = useRef<(word: number) => WordSelection | null>(() => null);
	const wordTapRef = useRef<(word: number) => void>(() => {});
	const searchRef = useRef<(query: string) => void>(() => {});
	const jumpSearchRef = useRef<(word: number, query: string) => boolean>(() => false);
	const view = useLayoutView(hostRef, session, {
		paginationStyle,
		pageTurnAnimation,
		pageTurnStyle,
		margin,
		columns: appearance,
		onTwoFingerTap: pause.toggle,
		onSelection: setSelected,
		highlightAt: (word) => highlightRef.current(word),
		onAnnotationTap: (tap) => tapRef.current(tap),
		onWordTap: (word) => wordTapRef.current(word),
	});
	const api = view?.api ?? null;
	const controller = session?.controller;
	const sittingRef = useRef<ReturnType<typeof useReadingSession> | null>(null);
	useTypography(
		hostRef,
		appearance,
		{ stack: props.fontFamily, isBold: props.isBold },
		props.book.language,
		() => api?.relayout(),
	);
	const annotations = useDecorationData(view?.decorations ?? null, {
		bookId: props.book.id,
		text: props.text,
		wordIndex: props.wordIndex,
		glossaryUnderline: appearance.showGlossaryUnderline,
	});
	const { glossaryRanges } = annotations;
	const goal = useOverlayData(view?.overlays ?? null, props.book, controller, glossaryRanges);
	const tapBook = { id: props.book.id, wordIndex: props.wordIndex };
	const taps = useAnnotationTaps(view, annotations, tapBook, highlightRef);
	useSessionFeed(session, sittingRef, setBrowsing);
	const playback = usePlayback(controller, props, view, goal.reportFurthestRead);
	pause.voiceRef.current = playback.voice;
	useReadingRuler(view?.overlays.ruler ?? null, controller, readingRuler, !playback.rsvp);
	const wordTaps = useWordTap(view, controller, session?.renderer.model, {
		language: props.book.language,
		isVoiceOn: playback.voice.status !== "off",
		onAddToGlossary: taps.glossary.editor.findOrCreate,
		onSearch: (word) => searchRef.current(word),
	});
	wordTapRef.current = wordTaps.wordTap;
	useJumpStart(jumpRequest, api?.goToWord ?? null, jumpSearchRef);
	useRsvpStart(rsvpRequest, playback, !!view, jumpRequest?.word != null);
	const mini = useQuickRsvp(session, props, playback, () => sittingRef.current?.markActivity());
	const anchors = useBookAnchors(session, hostRef);
	const zoom = useBookTaps(hostRef, anchors.onAnchor, !!playback.rsvp);
	const chapter = useChapterNav(props.book, view, session, !playback.rsvp);
	useVolumeKeys(appearance.volumeKeys, view, playback);
	const mode = playback.rsvp ? "rsvp" : paginationStyle;
	const sitting = useReadingSession({
		bookId: props.book.id,
		mode,
		rsvpIsPlaying: playback.isRsvpPlaying,
		wpmSetting: playback.wpm,
		isReading: !!api && !browsing && !pause.paused && playback.voice.status === "off",
		getPosition: () => controller?.word() ?? props.book.wordPosition,
		fontSize,
		onFurthestRead: goal.reportFurthestRead,
		isPlayingElsewhere: mini.isPlaying,
	});
	sittingRef.current = sitting;
	const { progress, discussion } = useReaderDiscussion({
		book: props.book,
		session,
		view,
		hostRef,
		goal,
		mode,
		isListening: playback.voice.status !== "off",
		dialWpm: playback.wpm ?? null,
		getRate: sitting.getLiveRate,
	});
	tapRef.current = (tap) => discussion.tap(tap) || taps.tap(tap);
	const shareSheet = useHighlightShareSheet();
	return (
		<ReaderChrome
			book={props.book}
			outline={outline}
			session={session}
			hostRef={hostRef}
			view={view}
			playback={playback}
			browsing={browsing}
			selection={{ isOn: !!selected, clear: () => view?.input.clearSelection() }}
			appearance={appearance}
			readerWidth={readerWidth}
			progress={progress}
			quickRsvp={mini}
			footer={chapter.footer}
			chapterNav={chapter.headerNav}
			glossary={taps.glossary}
			searchRef={searchRef}
			jumpSearchRef={jumpSearchRef}
			pause={pause}
		>
			<MiniBanner mini={mini} />
			<ListenHint mode={mode} />
			<div className="relative flex min-h-0 flex-1 flex-col">
				<div
					ref={hostRef}
					className={playback.rsvp ? "invisible min-h-0 flex-1" : "min-h-0 flex-1"}
					data-testid="reader-text"
					data-layout={api ? paginationStyle : undefined}
					data-browsing={browsing || undefined}
					data-active-underline={appearance.showActiveWordUnderline ? undefined : "off"}
					data-voice={playback.voice.status !== "off" || undefined}
				/>
				{wordTaps.dictionary}
				{playback.rsvp && (
					<RsvpMode
						text={props.text}
						wordIndex={props.wordIndex}
						tokenizerVersion={props.book.tokenizerVersion}
						language={props.book.language}
						rsvp={playback.rsvp}
						fontSize={fontSize}
						isSessionPaused={pause.paused}
						textAlign={appearance.textAlign}
						model={session?.renderer.model}
						onLookup={wordTaps.lookup}
						onFinished={chapter.onRsvpFinished}
					/>
				)}
			</div>
			{zoom}
			{anchors.popup}
			{discussion.ui}
			{shareSheet.sheet}
			{pause.overlay}
			{selected && view && session && (
				<SelectionBar
					key={selected.id}
					book={props.book}
					model={session.renderer.model}
					selection={selected}
					view={view}
					hostRef={hostRef}
					onAddToGlossary={taps.glossary.editor.findOrCreate}
					dictionary={{ onSearch: (word) => searchRef.current(word) }}
					onShareCard={shareSheet.open}
					{...discussion.selection}
				/>
			)}
		</ReaderChrome>
	);
}
