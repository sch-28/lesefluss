import { Button } from "@lesefluss/ui/button";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { toast } from "@/components/toast";
import {
	readerFontFamilyFor,
	readerFontStack,
	useAppearanceSettings,
} from "@/hooks/use-appearance-settings";
import { ReaderApiContext } from "@/pages/reader/reader-api/context";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { SessionPauseOverlay } from "@/pages/reader/session-pause-overlay";
import { useLoadedReaderFont } from "@/pages/reader/use-loaded-reader-font";
import { useReadingSession } from "@/pages/reader/use-reading-session";
import { queryHooks } from "@/services/db/hooks";
import { setNewReaderOn } from "@/services/reader-labs";
import { formatPercent } from "@/utils/format-percent";
import { createDecorations, type Decorations } from "../decorations/decorations";
import { attachInput, type BookInput } from "../input/attach-input";
import type { WordSelection } from "../input/selection";
import { positionViewOf, type ReaderLayout } from "../layouts/layout";
import { createPageLayout } from "../layouts/page-layout";
import { createScrollLayout } from "../layouts/scroll-layout";
import { createReaderApi } from "./reader-api";
import { SelectionBar } from "./selection-bar";
import { feedSession } from "./session-feed";
import { useDecorationData } from "./use-decoration-data";
import { type RenderedBookProps, useReaderSession } from "./use-reader-session";
import "../dom/reader.css";

/** The labs reader's entry point; it saves the position the legacy reader opens at. */
export default function LabsReaderShell({ id }: { id: string }) {
	const { data: book } = queryHooks.useBook(id);
	const { data: content, isError } = queryHooks.useBookContent(id);
	const { data: wordIndex } = queryHooks.useBookWordIndex(id);
	const { data: settings, isError: settingsFailed } = queryHooks.useSettings();
	const family = readerFontFamilyFor(settings?.readerFontFamily);
	const font = useLoadedReaderFont(settings || settingsFailed ? family : null, false);

	const text = content?.content;
	const ready = book && text && wordIndex && font;
	return (
		<div className="flex h-dvh flex-col bg-background" data-testid="labs-reader" data-book-id={id}>
			<PageHeader width="text" title={book?.title ?? "Labs reader"} backTo="/tabs/library" />
			{ready ? (
				<RenderedBook
					book={book}
					text={text}
					markup={content.markup ?? null}
					content={content}
					wordIndex={wordIndex}
					fontFamily={readerFontStack(family)}
				/>
			) : (
				<p className="flex-1 px-4 py-6 text-muted-foreground text-sm" role="status">
					{isError
						? "This book's text could not be loaded."
						: content && !text
							? "This book has no text to show."
							: "Loading…"}
				</p>
			)}
			<div className="flex justify-center py-3">
				<Button variant="outline" onClick={() => setNewReaderOn(false)}>
					Use the classic reader
				</Button>
			</div>
		</div>
	);
}

type View = {
	api: ReaderApi & { relayout(): void };
	decorations: Decorations;
	input: BookInput;
	rectsFor: ReaderLayout["rectsFor"];
};

/**
 * React renders only the frame. The section DOM and the position belong to the
 * book's session outside React; the layout on it is rebuilt only when the mode
 * changes, and the controller re-shows its kept word in the new layout.
 */
function RenderedBook(props: RenderedBookProps) {
	const hostRef = useRef<HTMLDivElement>(null);
	const appearance = useAppearanceSettings();
	const { paginationStyle, pageTurnAnimation, fontSize, margin } = appearance;
	const session = useReaderSession(props);
	const [view, setView] = useState<View | null>(null);
	const api = view?.api ?? null;
	const [browsing, setBrowsing] = useState(false);
	const [paused, setPaused] = useState(false);
	const [selected, setSelected] = useState<WordSelection | null>(null);
	const controller = session?.controller;
	useDecorationData(view?.decorations ?? null, {
		bookId: props.book.id,
		text: props.text,
		wordIndex: props.wordIndex,
		glossaryUnderline: appearance.showGlossaryUnderline,
	});

	const sitting = useReadingSession({
		bookId: props.book.id,
		mode: paginationStyle,
		isReading: !!api && !browsing && !paused,
		getPosition: () => controller?.word() ?? props.book.wordPosition,
		fontSize,
	});
	const sittingRef = useRef(sitting);
	sittingRef.current = sitting;

	useEffect(() => {
		if (!session) return;
		const { controller, renderer } = session;
		const wordCount = renderer.model.wordChars.length;
		setBrowsing(controller.browseAnchor() !== null);
		return feedSession(
			controller,
			{
				markActivity: () => sittingRef.current.markActivity(),
				end: () => sittingRef.current.endSession(),
				discard: () => sittingRef.current.discardSession(),
				rewind: (word) => sittingRef.current.rewindSession(word),
				backfill: (span) => sittingRef.current.backfillSession(span),
				setReading: (reading) => setBrowsing(!reading),
			},
			(word, undo) =>
				toast.info(`Reading position moved to ${formatPercent((word / wordCount) * 100)}`, {
					duration: 10_000,
					action: { label: "Undo", onClick: undo },
				}),
		);
	}, [session]);

	useEffect(() => {
		const host = hostRef.current;
		if (!host || !session) return;
		const { renderer, controller } = session;
		const page =
			paginationStyle === "page"
				? createPageLayout(renderer, { margin, animate: pageTurnAnimation })
				: null;
		const layout = page ?? createScrollLayout(renderer);
		layout.render(host);
		// Keys page the book only while its view has the focus.
		host.querySelector<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
		const stopNavigate = layout.onUserNavigate(controller);
		const detach = controller.attach(positionViewOf(layout));
		const readerApi = createReaderApi(layout, controller, paginationStyle);
		const decorations = createDecorations();
		const stopDecorating = layout.onSectionsChange(decorations.sync);
		const input = attachInput(host, layout, {
			wordTap: page ? undefined : (word) => controller.navigate(word, "word-tap"),
			twoFingerTap: () => setPaused((was) => !was),
			selection: setSelected,
			edgeTurn: page ? (direction) => page.turn(direction) : undefined,
		});
		const api = { ...readerApi, relayout: () => layout.relayout() };
		setView({ api, decorations, input, rectsFor: layout.rectsFor });
		return () => {
			setView(null);
			setSelected(null);
			input.stop();
			stopDecorating();
			decorations.dispose();
			readerApi.dispose();
			stopNavigate();
			detach();
			layout.destroy();
		};
	}, [session, paginationStyle, pageTurnAnimation, margin]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: the text settings are what changed the layout
	useEffect(() => {
		api?.relayout();
	}, [fontSize, props.fontFamily]);

	return (
		<ReaderApiContext.Provider value={api}>
			<div className="flex min-h-0 flex-1 flex-col">
				<div
					ref={hostRef}
					className="min-h-0 flex-1"
					data-testid="labs-reader-text"
					data-layout={api ? paginationStyle : undefined}
					data-browsing={browsing || undefined}
					style={{ fontFamily: props.fontFamily, fontSize }}
				/>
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
					/>
				)}
				<nav className="flex items-center justify-center gap-3 pt-3" aria-label="Layout">
					{browsing && (
						<>
							<Button variant="outline" onClick={() => controller?.back()}>
								Back
							</Button>
							<Button variant="outline" onClick={() => controller?.readFromHere()}>
								Read from here
							</Button>
						</>
					)}
					<Button
						variant="outline"
						onClick={() =>
							appearance.setPaginationStyle(paginationStyle === "page" ? "scroll" : "page")
						}
					>
						{paginationStyle === "page" ? "Scroll layout" : "Page layout"}
					</Button>
					<Button
						variant="outline"
						aria-label="Smaller text"
						onClick={() => appearance.adjustFontSize(-2)}
					>
						A−
					</Button>
					<Button
						variant="outline"
						aria-label="Larger text"
						onClick={() => appearance.adjustFontSize(2)}
					>
						A+
					</Button>
				</nav>
			</div>
		</ReaderApiContext.Provider>
	);
}
