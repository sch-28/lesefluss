/**
 * AnnotationsSheet: single bottom drawer that merges the reader navigations:
 * Contents (chapter list), Bookmarks, Highlights, and Glossary. Empty segments
 * hide automatically, so a TXT book without chapters opens straight on
 * Bookmarks, Highlights or Glossary.
 *
 * Snap points keep the iOS-like half-then-full sheet behavior.
 */

import { Button } from "@lesefluss/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerHeader,
	DrawerTitle,
	drawerSnapPoints,
} from "@lesefluss/ui/drawer";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { Compass, Plus, Share2, X } from "lucide-react";
import type React from "react";
import { memo, useCallback, useMemo, useState } from "react";
import { useHighlightShareSheet } from "../../components/share-card/highlight-share-sheet";
import { useMediaQuery } from "../../hooks/use-media-query";
import type { Chapter, GlossaryEntry, Highlight } from "../../services/db/schema";
import { MOVED_LABEL, movedHighlightIds } from "../../services/moved-highlights";
import { SeriesChapterList } from "../library/series-chapter-list";
import BookmarkList, { type BookmarkRow } from "./bookmark-list";
import ContentsList from "./contents-list";
import GlossaryAvatar, { colorFromLabel } from "./glossary-avatar";
import { PercentGoTo } from "./percent-go-to";
import { HIGHLIGHT_COLOR_STYLE } from "./selection-toolbar";

type Tab = "contents" | "chapters" | "bookmarks" | "drawings" | "highlights" | "glossary";

function snippetFromText(text: string | null): string {
	if (!text) return "(no preview)";
	const cleaned = text.replace(/\s+/g, " ").trim();
	return cleaned.length > 60 ? `${cleaned.slice(0, 60)}…` : cleaned;
}

interface AnnotationsSheetProps {
	isOpen: boolean;
	/** Opens on Contents instead of the default tab, when the book has one. */
	opensOnContents?: boolean;
	onClose: () => void;
	chapters: Chapter[];
	currentChapterIndex: number;
	onJumpChapter: (startWord: number) => void;
	/** A book shown as pages: the page each chapter starts on. */
	chapterPageNumberOf?: (startWord: number) => number;
	seriesId?: string | null;
	bookmarks: BookmarkRow[];
	currentBookmarkId: string | null;
	onJumpBookmark: (word: number) => void;
	onRenameBookmark: (id: string, label: string) => void;
	onDeleteBookmark: (id: string) => void;
	highlights: Highlight[];
	onJumpHighlight: (highlight: Highlight) => void;
	glossary: GlossaryEntry[];
	currentBookId: string;
	onOpenEntry: (entry: GlossaryEntry) => void;
	onAddEntry: () => void;
	/** False for a page book: it has no highlights and no glossary. */
	hasWords?: boolean;
	/** False for a PDF's pages: their words take highlights, not glossary entries. */
	hasGlossary?: boolean;
	/** A text book's percent field over the tabs; a jump like a chapter's. */
	goToPercent?: { wordCount: number; onGoTo: (word: number) => void };
	/** A PDF can have an outline, so it keeps the Contents tab, empty, like its text view; a comic has none. */
	keepsContentsTab?: boolean;
	/** A page book's pages with marks drawn on them: how many, and their list. */
	drawings?: { drawnPageCount: number; list: (close: () => void) => React.ReactNode };
	/** Absent in RSVP, which never browses. */
	browse?: { isBrowsing: boolean; onToggle: () => void };
	/** Where focus goes when it closes; the default is the element focused before it opened. */
	onCloseAutoFocus?: (event: Event) => void;
}

const SNAP_POINTS = drawerSnapPoints([0.5, 1]);

const AnnotationsSheet: React.FC<AnnotationsSheetProps> = ({
	isOpen,
	opensOnContents = false,
	onClose,
	chapters,
	currentChapterIndex,
	onJumpChapter,
	chapterPageNumberOf,
	seriesId,
	bookmarks,
	currentBookmarkId,
	onJumpBookmark,
	onRenameBookmark,
	onDeleteBookmark,
	highlights,
	onJumpHighlight,
	glossary,
	currentBookId,
	onOpenEntry,
	onAddEntry,
	hasWords = true,
	hasGlossary = hasWords,
	goToPercent,
	keepsContentsTab = false,
	drawings,
	browse,
	onCloseAutoFocus,
}) => {
	const hasContents = chapters.length > 0;
	// Go to percent lives on the Contents tab, so a book without contents keeps the tab for it.
	const hasContentsTab = hasContents || goToPercent !== undefined || keepsContentsTab;
	const hasChapters = seriesId != null;
	const hasBookmarks = bookmarks.length > 0;
	const hasHighlights = highlights.length > 0;
	const hasDrawings = (drawings?.drawnPageCount ?? 0) > 0;
	const movedIds = useMemo(() => movedHighlightIds(highlights), [highlights]);
	const shareSheet = useHighlightShareSheet(isOpen && highlights.length > 0);

	// Chapters wins over Contents when both apply (web-novel imports have both;
	// the series chapter list is the more useful primary view for serial readers).
	const initialTab: Tab = hasChapters
		? "chapters"
		: hasContents
			? "contents"
			: hasBookmarks
				? "bookmarks"
				: hasDrawings
					? "drawings"
					: !hasWords
						? "bookmarks"
						: hasHighlights
							? "highlights"
							: hasContentsTab
								? "contents"
								: hasGlossary
									? "glossary"
									: "highlights";
	const wordTabs = [
		{
			value: "highlights" as const,
			ariaLabel: "Highlights",
			label: (
				<>
					Highlights
					{hasHighlights && (
						<span className="text-muted-foreground tabular-nums">{highlights.length}</span>
					)}
				</>
			),
		},
		...(hasGlossary ? [{ value: "glossary" as const, label: "Glossary" }] : []),
	];
	const [tab, setTab] = useState<Tab>(initialTab);
	const [snap, setSnap] = useState<number | string | null>(SNAP_POINTS[0]);

	// Reset tab and snap when the sheet opens. Adjusted during render rather
	// than in an effect so a child's mount-time request (ContentsList expanding
	// the sheet) isn't overridden by a later passive effect. Intentionally not
	// reactive to data changes mid-open: a user adding a highlight from another
	// path shouldn't yank them off the Glossary tab.
	const [wasOpen, setWasOpen] = useState(isOpen);
	if (isOpen !== wasOpen) {
		setWasOpen(isOpen);
		if (isOpen) {
			setTab(opensOnContents && hasContents ? "contents" : initialTab);
			setSnap(SNAP_POINTS[0]);
		}
	}

	const expandSheet = useCallback(() => setSnap(SNAP_POINTS[1]), []);
	const isSidePanel = useMediaQuery("(min-width: 768px)");

	const { bookEntries, globalEntries } = useMemo(() => {
		const book: GlossaryEntry[] = [];
		const global: GlossaryEntry[] = [];
		for (const e of glossary) {
			if (e.bookId === null) global.push(e);
			else if (e.bookId === currentBookId) book.push(e);
		}
		return { bookEntries: book, globalEntries: global };
	}, [glossary, currentBookId]);
	const isGlossaryEmpty = bookEntries.length === 0 && globalEntries.length === 0;
	// The Drawings tab stays while it is the one read, so deleting the last drawing leaves the list, and its Undo, in place.
	const tabs = [
		...(hasContentsTab ? [{ value: "contents" as const, label: "Contents" }] : []),
		...(hasChapters ? [{ value: "chapters" as const, label: "Chapters" }] : []),
		{
			value: "bookmarks" as const,
			ariaLabel: "Bookmarks",
			label: (
				<>
					Bookmarks
					{hasBookmarks && (
						<span className="text-muted-foreground tabular-nums">{bookmarks.length}</span>
					)}
				</>
			),
		},
		...(drawings && (hasDrawings || tab === "drawings")
			? [
					{
						value: "drawings" as const,
						ariaLabel: "Drawings",
						label: (
							<>
								Drawings
								{hasDrawings && (
									<span className="text-muted-foreground tabular-nums">
										{drawings.drawnPageCount}
									</span>
								)}
							</>
						),
					},
				]
			: []),
		...(hasWords ? wordTabs : []),
	];
	const shownTab = tabs.some(({ value }) => value === tab) ? tab : "bookmarks";
	// Bookmarks is the one tab every book has: alone, it needs no tab control (a comic without contents).
	const title = tabs.length > 1 ? "Contents and annotations" : "Bookmarks";

	return (
		<>
			<Drawer
				open={isOpen}
				onOpenChange={(open) => {
					if (!open) onClose();
				}}
				{...(isSidePanel
					? { direction: "right" as const }
					: { snapPoints: SNAP_POINTS, activeSnapPoint: snap, setActiveSnapPoint: setSnap })}
			>
				<DrawerContent
					aria-describedby={undefined}
					onCloseAutoFocus={onCloseAutoFocus}
					className="h-full md:data-[vaul-drawer-direction=right]:max-w-md"
				>
					<DrawerHeader className="flex-row items-center gap-2 pr-1 pb-2">
						<DrawerTitle className="min-w-0 flex-1">{title}</DrawerTitle>
						{browse && (
							<Button
								variant="outline"
								size="sm"
								onClick={() => {
									browse.onToggle();
									onClose();
								}}
								aria-pressed={browse.isBrowsing}
								data-testid="browse-toggle"
								className={cn("shrink-0", browse.isBrowsing && "text-primary")}
							>
								<Compass />
								Browse
							</Button>
						)}
						<Button variant="ghost" size="icon" onClick={onClose} aria-label="Close" title="Close">
							<X />
						</Button>
					</DrawerHeader>
					{tabs.length > 1 && (
						<div className="px-4 pb-3">
							<SegmentedControl
								aria-label="Annotations"
								value={shownTab}
								onValueChange={setTab}
								options={tabs}
								// Tight items fit four tabs at 390px; a fifth tab or a
								// large font scale scrolls sideways rather than breaking a label mid-word.
								className="w-full overflow-x-auto [scrollbar-width:none]"
								itemClassName="flex-[1_0_auto] gap-1 whitespace-nowrap px-1 text-sm"
							/>
						</div>
					)}
					{goToPercent && shownTab === "contents" && (
						<div className="px-4 pb-3">
							<PercentGoTo
								wordCount={goToPercent.wordCount}
								onGoTo={(word) => {
									goToPercent.onGoTo(word);
									onClose();
								}}
							/>
						</div>
					)}

					{/* Keyed so each tab starts at its own scroll position, not the last tab's. */}
					<div key={shownTab} className="relative flex-1 overflow-y-auto">
						{shownTab === "contents" && !hasContents && (
							<p className="m-0 px-5 py-8 text-center text-muted-foreground text-sm">
								This book has no table of contents.
							</p>
						)}
						{shownTab === "contents" && hasContents && (
							<ContentsList
								chapters={chapters}
								currentIndex={currentChapterIndex}
								pageNumberOf={chapterPageNumberOf}
								onJump={(startWord) => {
									onJumpChapter(startWord);
									onClose();
								}}
								obscuredHeight={isSidePanel ? 0 : window.innerHeight * (1 - SNAP_POINTS[0])}
								onNeedsFullHeight={expandSheet}
							/>
						)}

						{shownTab === "chapters" && seriesId && (
							<SeriesChapterList seriesId={seriesId} currentBookId={currentBookId} />
						)}

						{shownTab === "bookmarks" && (
							<BookmarkList
								rows={bookmarks}
								currentId={currentBookmarkId}
								onJump={(word) => {
									onJumpBookmark(word);
									onClose();
								}}
								onRename={onRenameBookmark}
								onDelete={onDeleteBookmark}
							/>
						)}

						{shownTab === "drawings" && drawings?.list(onClose)}

						{shownTab === "highlights" &&
							(highlights.length === 0 ? (
								<p className="m-0 px-5 py-8 text-center text-muted-foreground text-sm">
									No highlights yet.
								</p>
							) : (
								<ul className="flex flex-col">
									{highlights.map((h) => {
										const snippet = snippetFromText(h.text);
										return (
											<li key={h.id} className="flex items-start border-border border-b">
												<button
													type="button"
													onClick={() => {
														onJumpHighlight(h);
														onClose();
													}}
													className="flex min-w-0 flex-1 items-start gap-3 px-5 py-3 text-left transition-colors hover:bg-muted"
												>
													<span
														aria-hidden
														className="mt-1.5 size-3 shrink-0 rounded-full"
														style={{
															background:
																HIGHLIGHT_COLOR_STYLE[
																	h.color as keyof typeof HIGHLIGHT_COLOR_STYLE
																] ?? HIGHLIGHT_COLOR_STYLE.yellow,
														}}
													/>
													<div className="min-w-0 flex-1">
														<p className="m-0 text-foreground text-sm leading-snug">“{snippet}”</p>
														{h.note && (
															<p className="m-0 mt-1 text-muted-foreground text-xs italic">
																{h.note}
															</p>
														)}
														{movedIds.has(h.id) && (
															<p className="m-0 mt-1 text-2xs text-muted-foreground">
																{MOVED_LABEL}
															</p>
														)}
														{shareSheet.sharedIds.has(h.id) && (
															<p className="m-0 mt-1 text-2xs text-muted-foreground">
																Shared with friends
															</p>
														)}
													</div>
												</button>
												<Button
													variant="ghost"
													size="icon"
													className="mt-1.5 mr-2 shrink-0"
													aria-label="Share highlight"
													onClick={() => {
														onClose();
														shareSheet.open(h);
													}}
												>
													<Share2 />
												</Button>
											</li>
										);
									})}
								</ul>
							))}

						{shownTab === "glossary" && (
							<>
								{isGlossaryEmpty ? (
									// In the flow, not the corner button: at the half snap the sheet's bottom is off screen.
									<div className="flex flex-col items-center gap-3 px-5 py-8">
										<p className="m-0 text-center text-muted-foreground text-sm">No entries yet.</p>
										<Button variant="outline" size="sm" onClick={onAddEntry} data-toast-clear>
											<Plus />
											Add glossary entry
										</Button>
									</div>
								) : (
									<div className="flex flex-col">
										{bookEntries.length > 0 && (
											<>
												{/* ui-rules-allow: uppercase-tracked -- the reader stays as it is (LESE-215) */}
												<div className="sticky top-0 z-10 border-border border-b bg-popover px-5 py-2 font-semibold text-muted-foreground text-xs uppercase tracking-wide">
													This book
												</div>
												{bookEntries.map((e) => (
													<GlossaryRow key={e.id} entry={e} onOpen={onOpenEntry} />
												))}
											</>
										)}
										{globalEntries.length > 0 && (
											<>
												{/* ui-rules-allow: uppercase-tracked -- the reader stays as it is (LESE-215) */}
												<div className="sticky top-0 z-10 border-border border-b bg-popover px-5 py-2 font-semibold text-muted-foreground text-xs uppercase tracking-wide">
													Global
												</div>
												{globalEntries.map((e) => (
													<GlossaryRow key={e.id} entry={e} onOpen={onOpenEntry} />
												))}
											</>
										)}
									</div>
								)}
								{!isGlossaryEmpty && (
									<button
										type="button"
										onClick={onAddEntry}
										aria-label="Add glossary entry"
										data-toast-clear
										className="fixed right-4 bottom-4 inline-flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition hover:bg-primary/90 active:scale-[0.97]"
										// ui-rules-allow: inline-style-type -- the reader stays as it is (LESE-215)
										style={{ marginBottom: "var(--safe-bottom)" }}
									>
										<Plus className="size-5" />
									</button>
								)}
							</>
						)}
					</div>
				</DrawerContent>
			</Drawer>
			{shareSheet.sheet}
		</>
	);
};

interface GlossaryRowProps {
	entry: GlossaryEntry;
	onOpen: (entry: GlossaryEntry) => void;
}

const GlossaryRow: React.FC<GlossaryRowProps> = memo(({ entry, onOpen }) => {
	const color = entry.color || colorFromLabel(entry.label);
	return (
		<button
			type="button"
			onClick={() => onOpen(entry)}
			className="flex w-full items-center gap-3 border-border border-b px-5 py-3 text-left transition-colors hover:bg-muted"
		>
			<GlossaryAvatar label={entry.label} color={color} image={entry.image} size={32} />
			<div className="min-w-0 flex-1">
				<h3 className="m-0 font-semibold text-foreground text-sm">{entry.label}</h3>
				{entry.notes && (
					<p className="m-0 mt-0.5 truncate text-muted-foreground text-xs">{entry.notes}</p>
				)}
			</div>
		</button>
	);
});

export default AnnotationsSheet;
