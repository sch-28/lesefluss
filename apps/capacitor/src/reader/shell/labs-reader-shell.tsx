import type { WordIndex } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { toast } from "@/components/toast";
import { useBookSync } from "@/contexts/book-sync-context";
import {
	readerFontFamilyFor,
	readerFontStack,
	useAppearanceSettings,
} from "@/hooks/use-appearance-settings";
import { ReaderApiContext } from "@/pages/reader/reader-api/context";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { useLoadedReaderFont } from "@/pages/reader/use-loaded-reader-font";
import { useReadingSession } from "@/pages/reader/use-reading-session";
import { queryHooks } from "@/services/db/hooks";
import { queries } from "@/services/db/queries";
import type { Book, BookContent } from "@/services/db/schema";
import { setNewReaderOn } from "@/services/reader-labs";
import { formatPercent } from "@/utils/format-percent";
import { positionViewOf } from "../layouts/layout";
import { createPageLayout } from "../layouts/page-layout";
import { createScrollLayout } from "../layouts/scroll-layout";
import { buildBookModel } from "../model/book-model";
import { createReaderApi } from "./reader-api";
import { acquireReaderSession, type ReaderSession, sessionKey } from "./reader-session";
import { feedSession } from "./session-feed";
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

interface RenderedBookProps {
	book: Book;
	text: string;
	markup: string | null;
	/** The chapters, links and images a book without markup keeps beside its text. */
	content: Pick<BookContent, "chapters" | "linkRanges" | "imageAnchors">;
	wordIndex: WordIndex;
	fontFamily: string | undefined;
}

/** The book's session, held while this component is mounted. */
function useReaderSession(props: RenderedBookProps): ReaderSession | null {
	const latest = useRef(props);
	latest.current = props;
	const queryClient = useQueryClient();
	const { pushPosition } = useBookSync();
	const [session, setSession] = useState<ReaderSession | null>(null);
	const { book, text, markup } = props;
	const key = sessionKey(book.id, book.contentRev, text.length, markup?.length ?? 0);

	useEffect(() => {
		const { book, text, markup, content, wordIndex } = latest.current;
		const held = acquireReaderSession(key, {
			book,
			model: () =>
				buildBookModel(text, markup, wordIndex, {
					chapters: queries.parseChapters(content.chapters),
					links: queries.parseLinkRanges(content.linkRanges),
					images: queries.parseImageAnchors(content.imageAnchors),
				}),
			loadImage: (image) => queries.getBookImageData(book.id, image),
			queryClient,
		});
		setSession(held.session);
		return () => {
			setSession(null);
			held.leave();
		};
	}, [key, queryClient]);

	useEffect(() => {
		if (!session) return;
		session.setOnWritten((word) => void pushPosition(book.id, word).catch(() => {}));
		return () => session.setOnWritten(null);
	}, [session, pushPosition, book.id]);

	useEffect(() => {
		session?.considerRow({ wordPosition: book.wordPosition, updatedAt: book.updatedAt });
	}, [session, book.wordPosition, book.updatedAt]);

	return session;
}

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
	const [api, setApi] = useState<(ReaderApi & { relayout(): void }) | null>(null);
	const [browsing, setBrowsing] = useState(false);
	const controller = session?.controller;

	const sitting = useReadingSession({
		bookId: props.book.id,
		mode: paginationStyle,
		isReading: !!api && !browsing,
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
		const layout =
			paginationStyle === "page"
				? createPageLayout(renderer, { margin, animate: pageTurnAnimation })
				: createScrollLayout(renderer);
		layout.render(host);
		const stopInput = layout.onUserNavigate(controller);
		const detach = controller.attach(positionViewOf(layout));
		const readerApi = createReaderApi(layout, controller, paginationStyle);
		setApi({ ...readerApi, relayout: () => layout.relayout() });
		return () => {
			setApi(null);
			readerApi.dispose();
			stopInput();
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
