/**
 * The reader's contents, bookmarks, drawings, highlights and glossary: the tabs
 * and their lists, which the drawer and the side pane both show.
 */

import { Button } from "@lesefluss/ui/button";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { Plus, Share2 } from "lucide-react";
import type React from "react";
import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { SECTION_TITLE } from "../../components/section-header";
import { useStableCallback } from "../../hooks/use-stable-callback";
import type { Chapter, GlossaryEntry, Highlight } from "../../services/db/schema";
import { MOVED_LABEL, movedHighlightIds } from "../../services/moved-highlights";
import { SeriesChapterList } from "../library/series-chapter-list";
import BookmarkList, { type BookmarkRow } from "./bookmark-list";
import ContentsList from "./contents-list";
import GlossaryAvatar, { colorFromLabel } from "./glossary-avatar";
import { PercentGoTo } from "./percent-go-to";
import { HIGHLIGHT_COLOR_STYLE } from "./selection-toolbar";

const TABS = ["contents", "chapters", "bookmarks", "drawings", "highlights", "glossary"] as const;
export type AnnotationTab = (typeof TABS)[number];
export const isAnnotationTab = (tab: unknown): tab is AnnotationTab =>
	TABS.some((known) => known === tab);

export interface AnnotationsData {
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
	/** Over the glossary's entries: who is in the scene, and names to add. */
	scene?: React.ReactNode;
}

const withCount = (label: string, count: number) => ({
	ariaLabel: label,
	label: (
		<>
			{label}
			{count > 0 && <span className="text-muted-foreground tabular-nums">{count}</span>}
		</>
	),
});

/** The tabs this book has, and the one it opens on. `tab` is the one read now. */
export function annotationTabs(data: AnnotationsData, tab: AnnotationTab | null) {
	const { chapters, bookmarks, highlights, drawings, hasWords = true } = data;
	const hasGlossary = data.hasGlossary ?? hasWords;
	const hasContents = chapters.length > 0;
	// Go to percent lives on the Contents tab, so a book without contents keeps the tab for it.
	const hasContentsTab =
		hasContents || data.goToPercent !== undefined || (data.keepsContentsTab ?? false);
	const hasChapters = data.seriesId != null;
	const drawnPageCount = drawings?.drawnPageCount ?? 0;
	// Chapters wins over Contents when both apply (web-novel imports have both;
	// the series chapter list is the more useful primary view for serial readers).
	const initialTab: AnnotationTab = hasChapters
		? "chapters"
		: hasContents
			? "contents"
			: bookmarks.length > 0
				? "bookmarks"
				: drawnPageCount > 0
					? "drawings"
					: !hasWords
						? "bookmarks"
						: highlights.length > 0
							? "highlights"
							: hasContentsTab
								? "contents"
								: hasGlossary
									? "glossary"
									: "highlights";
	// The Drawings tab stays while it is the one read, so deleting the last drawing leaves the list, and its Undo, in place.
	const tabs: { value: AnnotationTab; label: React.ReactNode; ariaLabel?: string }[] = [
		...(hasContentsTab ? [{ value: "contents" as const, label: "Contents" }] : []),
		...(hasChapters ? [{ value: "chapters" as const, label: "Chapters" }] : []),
		{ value: "bookmarks", ...withCount("Bookmarks", bookmarks.length) },
		...(drawings && (drawnPageCount > 0 || tab === "drawings")
			? [{ value: "drawings" as const, ...withCount("Drawings", drawnPageCount) }]
			: []),
		...(hasWords
			? [
					{ value: "highlights" as const, ...withCount("Highlights", highlights.length) },
					...(hasGlossary ? [{ value: "glossary" as const, label: "Glossary" }] : []),
				]
			: []),
	];
	// Bookmarks is the one tab every book has: alone, it needs no tab control (a comic without contents).
	const title = tabs.length > 1 ? "Contents and annotations" : "Bookmarks";
	return { tabs, initialTab, hasContents, title };
}

type PanelProps = AnnotationsData & {
	tab: AnnotationTab;
	onTab: (tab: AnnotationTab) => void;
	/** After a jump or an opened entry: the drawer closes, the pane hands the focus back. */
	onDone: () => void;
	/** The share sheet outlives the drawer, so whoever shows the panel holds it. */
	share: { sharedIds: ReadonlySet<string>; open: (highlight: Highlight) => void };
	/** The part of the lists below the screen at the drawer's first snap point. */
	obscuredHeight?: number;
	onNeedsFullHeight?: () => void;
	/** The pane stays open while reading: its contents follow the chapter. */
	followsChapter?: boolean;
};

const noop = () => {};

export function AnnotationsPanel({
	tab,
	onTab,
	onDone,
	share,
	obscuredHeight = 0,
	onNeedsFullHeight = noop,
	followsChapter = false,
	...data
}: PanelProps) {
	const { goToPercent, highlights, drawings, chapters, bookmarks } = data;
	const { tabs, hasContents } = annotationTabs(data, tab);
	const shownTab = tabs.some(({ value }) => value === tab) ? tab : "bookmarks";
	const tabsRef = useRef<HTMLDivElement>(null);
	// A narrow row, a new count or a resized pane can leave the chosen tab outside it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: another tab is another element to show
	useLayoutEffect(() => {
		const row = tabsRef.current?.firstElementChild;
		if (!row) return;
		const reveal = () => {
			const chosen = row.querySelector<HTMLElement>('[data-state="on"]');
			if (!chosen) return;
			const rowBox = row.getBoundingClientRect();
			const box = chosen.getBoundingClientRect();
			if (box.left < rowBox.left) row.scrollLeft -= rowBox.left - box.left;
			else if (box.right > rowBox.right) row.scrollLeft += box.right - rowBox.right;
		};
		reveal();
		const resized = new ResizeObserver(reveal);
		for (const box of [row, ...row.children]) resized.observe(box);
		return () => resized.disconnect();
	}, [shownTab, tabs.length]);

	const jumpChapter = useStableCallback((word: number) => {
		data.onJumpChapter(word);
		onDone();
	});
	const jumpBookmark = useStableCallback((word: number) => {
		data.onJumpBookmark(word);
		onDone();
	});
	const jumpHighlight = useStableCallback((highlight: Highlight) => {
		data.onJumpHighlight(highlight);
		onDone();
	});
	const shareHighlight = useStableCallback((highlight: Highlight) => {
		onDone();
		share.open(highlight);
	});
	const renameBookmark = useStableCallback(data.onRenameBookmark);
	const deleteBookmark = useStableCallback(data.onDeleteBookmark);
	const openEntry = useStableCallback(data.onOpenEntry);

	return (
		<>
			{tabs.length > 1 && (
				<div className="px-4 pb-3" ref={tabsRef}>
					<SegmentedControl
						aria-label="Annotations"
						value={shownTab}
						onValueChange={onTab}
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
							onDone();
						}}
					/>
				</div>
			)}

			<div className="relative flex min-h-0 flex-1 flex-col">
				{/* Keyed so each tab starts at its own scroll position, not the last tab's. */}
				<div key={shownTab} className="relative min-h-0 flex-1 overflow-y-auto">
					{shownTab === "contents" && !hasContents && (
						<p className="m-0 px-5 py-8 text-center text-muted-foreground text-sm">
							This book has no table of contents.
						</p>
					)}
					{shownTab === "contents" && hasContents && (
						<ContentsList
							chapters={chapters}
							currentIndex={data.currentChapterIndex}
							pageNumberOf={data.chapterPageNumberOf}
							onJump={jumpChapter}
							obscuredHeight={obscuredHeight}
							onNeedsFullHeight={onNeedsFullHeight}
							followsCurrent={followsChapter}
						/>
					)}
					{shownTab === "chapters" && data.seriesId && (
						<SeriesChapterList seriesId={data.seriesId} currentBookId={data.currentBookId} />
					)}
					{shownTab === "bookmarks" && (
						<BookmarkList
							rows={bookmarks}
							currentId={data.currentBookmarkId}
							onJump={jumpBookmark}
							onRename={renameBookmark}
							onDelete={deleteBookmark}
						/>
					)}
					{shownTab === "drawings" && drawings?.list(onDone)}
					{shownTab === "highlights" && (
						<HighlightList
							highlights={highlights}
							sharedIds={share.sharedIds}
							onJump={jumpHighlight}
							onShare={shareHighlight}
						/>
					)}
					{shownTab === "glossary" && (
						<GlossaryTab
							glossary={data.glossary}
							bookId={data.currentBookId}
							scene={data.scene}
							onOpen={openEntry}
							onAdd={data.onAddEntry}
						/>
					)}
				</div>
				{shownTab === "glossary" && data.glossary.length > 0 && (
					<button
						type="button"
						onClick={data.onAddEntry}
						aria-label="Add glossary entry"
						data-toast-clear
						className="absolute right-4 bottom-4 z-20 inline-flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition hover:bg-primary/90 active:scale-[0.97]"
						// ui-rules-allow: inline-style-type -- the reader stays as it is (LESE-215)
						style={{ marginBottom: "var(--safe-bottom)" }}
					>
						<Plus className="size-5" />
					</button>
				)}
			</div>
		</>
	);
}

function snippetFromText(text: string | null): string {
	if (!text) return "(no preview)";
	const cleaned = text.replace(/\s+/g, " ").trim();
	return cleaned.length > 60 ? `${cleaned.slice(0, 60)}…` : cleaned;
}

const HighlightList = memo(function HighlightList({
	highlights,
	sharedIds,
	onJump,
	onShare,
}: {
	highlights: Highlight[];
	sharedIds: ReadonlySet<string>;
	onJump: (highlight: Highlight) => void;
	onShare: (highlight: Highlight) => void;
}) {
	const movedIds = useMemo(() => movedHighlightIds(highlights), [highlights]);
	if (highlights.length === 0)
		return (
			<p className="m-0 px-5 py-8 text-center text-muted-foreground text-sm">No highlights yet.</p>
		);
	return (
		<ul className="flex flex-col">
			{highlights.map((h) => (
				<li key={h.id} className="flex items-start border-border border-b">
					<button
						type="button"
						onClick={() => onJump(h)}
						className="flex min-w-0 flex-1 items-start gap-3 px-5 py-3 text-left transition-colors hover:bg-muted"
					>
						<span
							aria-hidden
							className="mt-1.5 size-3 shrink-0 rounded-full"
							style={{
								background:
									HIGHLIGHT_COLOR_STYLE[h.color as keyof typeof HIGHLIGHT_COLOR_STYLE] ??
									HIGHLIGHT_COLOR_STYLE.yellow,
							}}
						/>
						<div className="min-w-0 flex-1">
							<p className="m-0 text-foreground text-sm leading-snug">
								“{snippetFromText(h.text)}”
							</p>
							{h.note && <p className="m-0 mt-1 text-muted-foreground text-xs italic">{h.note}</p>}
							{movedIds.has(h.id) && (
								<p className="m-0 mt-1 text-2xs text-muted-foreground">{MOVED_LABEL}</p>
							)}
							{sharedIds.has(h.id) && (
								<p className="m-0 mt-1 text-2xs text-muted-foreground">Shared with friends</p>
							)}
						</div>
					</button>
					<Button
						variant="ghost"
						size="icon"
						className="mt-1.5 mr-2 shrink-0"
						aria-label="Share highlight"
						onClick={() => onShare(h)}
					>
						<Share2 />
					</Button>
				</li>
			))}
		</ul>
	);
});

function GlossaryTab({
	glossary,
	bookId,
	scene,
	onOpen,
	onAdd,
}: {
	glossary: GlossaryEntry[];
	bookId: string;
	scene: React.ReactNode;
	onOpen: (entry: GlossaryEntry) => void;
	onAdd: () => void;
}) {
	const groups = [
		{ title: "This book", entries: glossary.filter((e) => e.bookId === bookId) },
		{ title: "Global", entries: glossary.filter((e) => e.bookId === null) },
	].filter(({ entries }) => entries.length > 0);
	return (
		<>
			{scene}
			{groups.length === 0 ? (
				// In the flow, not the corner button: at the half snap the sheet's bottom is off screen.
				<div className="flex flex-col items-center gap-3 px-5 py-8">
					<p className="m-0 text-center text-muted-foreground text-sm">No entries yet.</p>
					<Button variant="outline" size="sm" onClick={onAdd} data-toast-clear>
						<Plus />
						Add glossary entry
					</Button>
				</div>
			) : (
				// The corner button never covers the last row.
				<div className="flex flex-col pb-20">
					{groups.map(({ title, entries }) => (
						<div key={title}>
							<GlossaryHeading>{title}</GlossaryHeading>
							{entries.map((e) => (
								<GlossaryRow key={e.id} entry={e} onOpen={onOpen} />
							))}
						</div>
					))}
				</div>
			)}
		</>
	);
}

export function GlossaryHeading({ children }: { children: React.ReactNode }) {
	return (
		<h3
			className={cn(SECTION_TITLE, "sticky top-0 z-10 border-border border-b bg-popover px-5 py-2")}
		>
			{children}
		</h3>
	);
}

export const GlossaryRow = memo(function GlossaryRow({
	entry,
	onOpen,
	noteLines = 1,
}: {
	entry: GlossaryEntry;
	onOpen: (entry: GlossaryEntry) => void;
	noteLines?: 1 | 3;
}) {
	const color = entry.color || colorFromLabel(entry.label);
	return (
		<button
			type="button"
			onClick={() => onOpen(entry)}
			className="flex w-full items-center gap-3 border-border border-b px-5 py-3 text-left transition-colors hover:bg-muted"
		>
			<GlossaryAvatar label={entry.label} color={color} image={entry.image} size={32} />
			<div className="min-w-0 flex-1">
				<h4 className="m-0 font-semibold text-foreground text-sm">{entry.label}</h4>
				{entry.notes && (
					<p
						className={cn(
							"m-0 mt-0.5 text-muted-foreground text-xs",
							noteLines === 1 ? "truncate" : "line-clamp-3",
						)}
					>
						{entry.notes}
					</p>
				)}
			</div>
		</button>
	);
});
