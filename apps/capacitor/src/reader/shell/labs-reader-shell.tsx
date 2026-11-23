import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { useTheme } from "@/contexts/theme-context";
import {
	readerFontFamilyFor,
	readerFontStack,
	useAppearanceSettings,
} from "@/hooks/use-appearance-settings";
import { useElementWidth } from "@/hooks/use-element-width";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import { ReaderApiContext } from "@/pages/reader/reader-api/context";
import { SessionPauseOverlay } from "@/pages/reader/session-pause-overlay";
import { useLoadedReaderFont } from "@/pages/reader/use-loaded-reader-font";
import { useReadingSession } from "@/pages/reader/use-reading-session";
import { holdBookText } from "@/services/book-text-holds";
import { queryHooks } from "@/services/db/hooks";
import type { WordSelection } from "../input/selection";
import { useBookAnchors } from "./book-anchors";
import { useBookTaps } from "./book-taps";
import { LoadStatus, useChapterGate } from "./chapter-gate";
import { ClassicReaderButton } from "./classic-reader-button";
import { PlaybackControls } from "./playback-controls";
import { useProgressExtras } from "./progress-label";
import { MiniBanner, useQuickRsvp } from "./quick-rsvp";
import { ReaderChrome } from "./reader-chrome";
import { ReaderNav } from "./reader-nav";
import { RsvpMode } from "./rsvp-mode";
import { SelectionBar } from "./selection-bar";
import { type AnnotationTap, useAnnotationTaps } from "./use-annotation-taps";
import { useChapterNav } from "./use-chapter-nav";
import { useDecorationData } from "./use-decoration-data";
import { useLayoutView } from "./use-layout-view";
import { useOverlayData } from "./use-overlay-data";
import { usePlayback } from "./use-playback";
import { type RenderedBookProps, useReaderSession } from "./use-reader-session";
import { useReadingRuler } from "./use-reading-ruler";
import { useSessionFeed } from "./use-session-feed";
import { useTypography } from "./use-typography";
import { useVolumeKeys } from "./use-volume-keys";
import "../dom/reader.css";

/** The labs reader's entry point; it saves the position the legacy reader opens at. */
export default function LabsReaderShell({ id }: { id: string }) {
	// A pull that swaps the text waits until the reader lets go; an upgrade is refused meanwhile (§17 N13b).
	useEffect(() => holdBookText(id), [id]);
	const { data: book } = queryHooks.useBook(id);
	const { data: content, isError } = queryHooks.useBookContent(id);
	const { data: wordIndex } = queryHooks.useBookWordIndex(id);
	const { data: images, isError: imagesFailed } = queryHooks.useBookImages(id);
	const { data: settings, isError: settingsFailed } = queryHooks.useSettings();
	const family = readerFontFamilyFor(settings?.readerFontFamily);
	const font = useLoadedReaderFont(
		settings || settingsFailed ? family : null,
		settings?.readerBold ?? false,
	);
	const { theme } = useTheme();
	const chapter = useChapterGate(book);

	const text = content?.content;
	const ready = book && text && wordIndex && font && (images || imagesFailed) && chapter.isReady;
	return (
		<div
			className={`reader-theme-${theme} flex h-dvh flex-col bg-background`}
			data-testid="labs-reader"
			data-book-id={id}
		>
			{!ready && (
				<PageHeader width="text" title={book?.title ?? "Labs reader"} backTo="/tabs/library" />
			)}
			<ReaderAnnouncer />
			{ready ? (
				<RenderedBook
					book={book}
					text={text}
					markup={content.markup ?? null}
					content={content}
					wordIndex={wordIndex}
					images={images ?? []}
					fontFamily={readerFontStack(font.family)}
					isBold={font.isBold}
				/>
			) : (
				<>
					<LoadStatus chapter={chapter} isError={isError} isEmpty={!!content && !text} />
					<ClassicReaderButton />
				</>
			)}
		</div>
	);
}

/** React renders only the frame. The section DOM and the position belong to the book's session outside React. */
function RenderedBook(props: RenderedBookProps) {
	const hostRef = useRef<HTMLDivElement>(null);
	const readerWidth = useElementWidth(hostRef);
	const appearance = useAppearanceSettings();
	const { paginationStyle, pageTurnAnimation, fontSize, margin } = appearance;
	const session = useReaderSession(props);
	const [browsing, setBrowsing] = useState(false);
	const [paused, setPaused] = useState(false);
	const [selected, setSelected] = useState<WordSelection | null>(null);
	const tapRef = useRef<(tap: AnnotationTap) => boolean>(() => false);
	const view = useLayoutView(hostRef, session, {
		paginationStyle,
		pageTurnAnimation,
		margin,
		onTwoFingerTap: () => setPaused((was) => !was),
		onSelection: setSelected,
		onAnnotationTap: (tap) => tapRef.current(tap),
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
	const taps = useAnnotationTaps(view, annotations, {
		id: props.book.id,
		wordIndex: props.wordIndex,
	});
	tapRef.current = taps.tap;

	useSessionFeed(session, sittingRef, setBrowsing);

	const playback = usePlayback(
		controller,
		props,
		view?.decorations ?? null,
		goal.reportFurthestRead,
	);
	useReadingRuler(
		view?.overlays.ruler ?? null,
		controller,
		appearance.readingRuler,
		!playback.rsvp,
	);
	const mini = useQuickRsvp(session, props, playback, () => sittingRef.current?.markActivity());
	const anchors = useBookAnchors(session);
	const zoom = useBookTaps(hostRef, anchors.onAnchor);
	const chapter = useChapterNav(props.book, view, session);
	useVolumeKeys(appearance.volumeKeys, view, playback);

	const mode = playback.rsvp ? "rsvp" : paginationStyle;
	const sitting = useReadingSession({
		bookId: props.book.id,
		mode,
		rsvpIsPlaying: playback.isRsvpPlaying,
		wpmSetting: playback.wpm,
		isReading: !!api && !browsing && !paused && playback.voice.status === "off",
		getPosition: () => controller?.word() ?? props.book.wordPosition,
		fontSize,
		onFurthestRead: goal.reportFurthestRead,
		isPlayingElsewhere: mini.isPlaying,
	});
	sittingRef.current = sitting;
	const words = session?.renderer.model.wordChars.length ?? 0;
	const progress = useProgressExtras({
		book: props.book,
		controller,
		wordCount: words,
		goal,
		mode,
		isListening: playback.voice.status !== "off",
		dialWpm: playback.wpm ?? null,
		getRate: sitting.getLiveRate,
	});

	return (
		<ReaderApiContext.Provider value={api}>
			<ReaderChrome
				book={props.book}
				text={props.text}
				session={session}
				view={view}
				playback={playback}
				browsing={browsing}
				selection={{ isOn: !!selected, clear: () => view?.input.clearSelection() }}
				appearance={appearance}
				readerWidth={readerWidth}
				progress={progress}
				quickRsvp={mini}
				footer={chapter.footer}
				glossary={taps.glossary}
			>
				<MiniBanner mini={mini} />
				<div className="relative flex min-h-0 flex-1 flex-col">
					<div
						ref={hostRef}
						className={playback.rsvp ? "invisible min-h-0 flex-1" : "min-h-0 flex-1"}
						data-testid="labs-reader-text"
						data-layout={api ? paginationStyle : undefined}
						data-browsing={browsing || undefined}
					/>
					{playback.rsvp && (
						<RsvpMode
							text={props.text}
							wordIndex={props.wordIndex}
							tokenizerVersion={props.book.tokenizerVersion}
							language={props.book.language}
							rsvp={playback.rsvp}
							fontSize={fontSize}
							isSessionPaused={paused}
							onFinished={chapter.onRsvpFinished}
						/>
					)}
					<ReaderNav browsing={browsing && !playback.rsvp} controller={controller} words={words} />
					<PlaybackControls playback={playback} />
				</div>
				{zoom}
				{anchors.popup}
				{paused && <SessionPauseOverlay onResume={() => setPaused(false)} />}
				{selected && view && session && (
					<SelectionBar
						key={`${selected.start}-${selected.end}`}
						book={props.book}
						model={session.renderer.model}
						words={selected}
						rectsFor={view.rectsFor}
						onHold={view.input.hold}
						onDone={view.input.clearSelection}
						onAddToGlossary={taps.glossary.editor.findOrCreate}
					/>
				)}
			</ReaderChrome>
		</ReaderApiContext.Provider>
	);
}
