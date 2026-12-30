import { Button } from "@lesefluss/ui/button";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { SearchField } from "@lesefluss/ui/search-field";
import { cn } from "@lesefluss/ui/utils";
import { useNavigate } from "@tanstack/react-router";
import { Check } from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Virtualizer } from "virtua";
import { applyLibraryView, buildLibraryItems } from "../../pages/library/sort-filter";
import { useGridColumns, useScroller } from "../../pages/library/virtual-book-grid";
import type { Book } from "../../services/db/schema";
import { bookTitle } from "../../utils/entry-title";
import BookCover from "../book-cover";
import { PAGE_WIDTH_PX } from "../page-container";

export type QuickFilter = { id: string; label: string; matches: (book: Book) => boolean };

type Props = {
	books: readonly Book[];
	/** Iterated in pick order, which an ordered collection numbers by. */
	selected: ReadonlySet<string>;
	onSelectedChange: (next: Set<string>) => void;
	/** Shown ticked and not selectable, e.g. books already in the collection. */
	lockedIds?: ReadonlySet<string>;
	lockedLabel?: string;
	layout?: "rows" | "grid";
	/** Chips after All and Picked. */
	quickFilters?: readonly QuickFilter[];
	/** Shows each pick's place in `selected` as #N. */
	showOrder?: boolean;
	covers?: ReadonlyMap<string, string>;
	/** Listed before the rest, e.g. a collection's members while editing it. */
	firstIds?: ReadonlySet<string>;
	/** Scrolls the list in a box of its own, so what follows it on the page stays in reach. */
	boxed?: boolean;
};

const ALL = "all";
const PICKED = "picked";
const NONE: ReadonlySet<string> = new Set();
const NO_FILTERS: readonly QuickFilter[] = [];

/**
 * Search and pick books from the library. Controlled: it owns only its search
 * and chip, and never writes; the caller decides what a pick means.
 *
 * Shift-click picks or unpicks the range from the last row clicked, `x` toggles
 * the focused row.
 */
export const BookSelection: React.FC<Props> = ({
	books,
	selected,
	onSelectedChange,
	lockedIds = NONE,
	lockedLabel = "Added",
	layout = "rows",
	quickFilters = NO_FILTERS,
	showOrder = false,
	covers,
	firstIds = NONE,
	boxed = false,
}) => {
	const [search, setSearch] = useState("");
	const [chip, setChip] = useState(ALL);
	const anchorRef = useRef<string | null>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const page = useScroller(listRef);
	const scrollRef = boxed ? listRef : page.scrollRef;
	const startMargin = boxed ? 0 : page.startMargin;
	// The box is not mounted while the library is empty, so its observers wait for the first book.
	const fades = useEdgeFades(listRef, boxed && books.length > 0);
	const gridCols = useGridColumns(PAGE_WIDTH_PX.text);
	const cols = layout === "grid" ? gridCols : 1;

	const items = useMemo(() => buildLibraryItems([...books], [], new Map()), [books]);
	const matching = useMemo(() => {
		const found = applyLibraryView(items, { filter: {}, sortBy: "recent", search }).flatMap((it) =>
			it.kind === "book" ? [it.book] : [],
		);
		if (firstIds.size === 0) return found;
		return [
			...found.filter((b) => firstIds.has(b.id)),
			...found.filter((b) => !firstIds.has(b.id)),
		];
	}, [items, search, firstIds]);
	const activeFilter = quickFilters.find((f) => f.id === chip);
	const visible = useMemo(() => {
		if (chip === PICKED) return matching.filter((b) => selected.has(b.id));
		if (activeFilter) return matching.filter(activeFilter.matches);
		return matching;
	}, [matching, chip, activeFilter, selected]);

	const order = useMemo(() => {
		const out = new Map<string, number>();
		for (const id of selected) out.set(id, out.size + 1);
		return out;
	}, [selected]);

	const toggle = (id: string, extend: boolean) => {
		if (lockedIds.has(id)) return;
		const next = new Set(selected);
		const anchor = anchorRef.current;
		const from = anchor ? visible.findIndex((b) => b.id === anchor) : -1;
		const to = visible.findIndex((b) => b.id === id);
		if (extend && anchor && from >= 0 && to >= 0 && from !== to) {
			const pick = selected.has(anchor);
			const step = from < to ? 1 : -1;
			for (let i = from; i !== to + step; i += step) {
				const rowId = (visible[i] as Book).id;
				if (lockedIds.has(rowId)) continue;
				if (pick) next.add(rowId);
				else next.delete(rowId);
			}
		} else if (next.has(id)) {
			next.delete(id);
		} else {
			next.add(id);
		}
		anchorRef.current = id;
		onSelectedChange(next);
	};

	const rows = useMemo(() => {
		const out: Book[][] = [];
		for (let i = 0; i < visible.length; i += cols) out.push(visible.slice(i, i + cols));
		return out;
	}, [visible, cols]);

	const chips = [
		{ id: ALL, label: "All" },
		{ id: PICKED, label: selected.size > 0 ? `Picked · ${selected.size}` : "Picked" },
		...quickFilters,
	];

	const renderBook = (book: Book) => {
		const locked = lockedIds.has(book.id);
		const isOn = locked || selected.has(book.id);
		const place = showOrder && !locked ? order.get(book.id) : undefined;
		return (
			<button
				key={book.id}
				type="button"
				data-book-id={book.id}
				aria-pressed={isOn}
				disabled={locked}
				onMouseDown={(e) => {
					if (e.shiftKey) e.preventDefault();
				}}
				onClick={(e) => toggle(book.id, e.shiftKey)}
				onKeyDown={(e) => {
					if (e.key !== "x" || e.metaKey || e.ctrlKey || e.altKey) return;
					e.preventDefault();
					toggle(book.id, false);
				}}
				className={cn(
					"relative w-full rounded-lg border text-left transition-colors disabled:cursor-default",
					layout === "grid" ? "flex flex-col gap-2 p-1.5" : "flex items-center gap-3 p-2",
					isOn && !locked ? "border-primary bg-primary/5" : "border-transparent hover:bg-muted",
					locked ? "opacity-60" : "",
				)}
			>
				<div
					className={
						layout === "grid"
							? "aspect-[2/3] w-full overflow-hidden"
							: "h-15 w-10 shrink-0 overflow-hidden"
					}
				>
					<BookCover book={book} size="full" cover={covers?.get(book.id) ?? null} />
				</div>
				<div className="min-w-0 flex-1">
					<p className="m-0 truncate font-medium text-sm">{bookTitle(book)}</p>
					<p className="m-0 truncate text-muted-foreground text-xs">
						{locked ? lockedLabel : book.author}
					</p>
				</div>
				<span
					aria-hidden
					className={cn(
						"inline-flex size-6 shrink-0 items-center justify-center rounded-full border font-semibold text-xs tabular-nums",
						layout === "grid" ? "absolute top-3 right-3" : "",
						isOn
							? "border-primary bg-primary text-primary-foreground"
							: "border-border bg-background",
					)}
				>
					{place !== undefined ? `#${place}` : isOn ? <Check className="size-3.5" /> : null}
				</span>
			</button>
		);
	};

	if (books.length === 0) return <EmptyLibrary />;

	return (
		<div className="flex flex-col gap-3">
			<SearchField
				value={search}
				onValueChange={setSearch}
				placeholder="Search title or author"
				aria-label="Search books"
			/>
			<div
				role="toolbar"
				aria-label="Show"
				className="flex gap-2 overflow-x-auto [scrollbar-width:none]"
			>
				{chips.map((c) => (
					<FilterChip key={c.id} selected={chip === c.id} onClick={() => setChip(c.id)}>
						{c.label}
					</FilterChip>
				))}
			</div>
			<div
				ref={listRef}
				data-testid="book-selection"
				className={cn(boxed && "max-h-[min(28rem,50vh)] overflow-y-auto overscroll-contain")}
				// Scroll padding as deep as the fade, so a Tab-focused row scrolls clear of it.
				style={boxed ? { maskImage: edgeMask(fades), scrollPaddingBlock: FADE } : undefined}
			>
				{visible.length === 0 ? (
					<p className="m-0 py-8 text-center text-muted-foreground text-sm">
						{chip === PICKED ? "Nothing picked yet." : "No books match."}
					</p>
				) : (
					<Virtualizer scrollRef={scrollRef} startMargin={startMargin} bufferSize={600}>
						{rows.map((row) =>
							layout === "grid" ? (
								<div
									key={row.map((b) => b.id).join()}
									className="grid gap-2 pb-2"
									style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
								>
									{row.map(renderBook)}
								</div>
							) : (
								<div key={(row[0] as Book).id} className="pb-1">
									{renderBook(row[0] as Book)}
								</div>
							),
						)}
					</Virtualizer>
				)}
			</div>
		</div>
	);
};

type Fades = { top: boolean; bottom: boolean };
const NO_FADES: Fades = { top: false, bottom: false };

/** Which edges of a scroll box have rows hidden beyond them. */
function useEdgeFades(ref: React.RefObject<HTMLElement | null>, isOn: boolean): Fades {
	const [fades, setFades] = useState(NO_FADES);
	useEffect(() => {
		const box = ref.current;
		if (!isOn || !box) return;
		const measure = () => {
			const top = box.scrollTop > 1;
			const bottom = box.scrollTop + box.clientHeight < box.scrollHeight - 1;
			setFades((was) => (was.top === top && was.bottom === bottom ? was : { top, bottom }));
		};
		measure();
		box.addEventListener("scroll", measure, { passive: true });
		// The box's own size and the virtualised rows' height (filter, search) both move the ends.
		const resize = new ResizeObserver(measure);
		resize.observe(box);
		const content = new MutationObserver(() => {
			for (const child of box.children) resize.observe(child);
		});
		for (const child of box.children) resize.observe(child);
		content.observe(box, { childList: true });
		return () => {
			box.removeEventListener("scroll", measure);
			resize.disconnect();
			content.disconnect();
		};
	}, [ref, isOn]);
	return fades;
}

const FADE = "1.5rem";

function edgeMask({ top, bottom }: Fades): string | undefined {
	if (!top && !bottom) return undefined;
	return `linear-gradient(to bottom, ${top ? "transparent" : "black"}, black ${top ? FADE : "0px"}, black calc(100% - ${bottom ? FADE : "0px"}), ${bottom ? "transparent" : "black"})`;
}

function EmptyLibrary() {
	const navigate = useNavigate();
	return (
		<div className="flex flex-col items-center gap-3 py-8 text-center" data-testid="book-selection">
			<p className="m-0 text-muted-foreground text-sm">
				Your library is empty. Import a book first.
			</p>
			<Button variant="outline" onClick={() => void navigate({ to: "/tabs/library" })}>
				Go to library
			</Button>
		</div>
	);
}
