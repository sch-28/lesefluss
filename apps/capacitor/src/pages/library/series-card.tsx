/**
 * SeriesCard — library grid item for an imported web-novel/serial.
 *
 * Interaction model is identical to BookCard (both use `useLongPress`):
 *   Short tap  → onOpen  (navigate to last-read or chapter 0); Ctrl / Cmd-click → onToggle
 *   Long press → onMenu  (action sheet: Delete)
 *
 * `chapterCount` is passed in from the page-level batched query rather than
 * fetched per-card to avoid N+1 round trips on library mount.
 */

import { cn } from "@lesefluss/ui/utils";
import type React from "react";
import { useId } from "react";
import { CARD_TITLE } from "@/components/card";
import CoverImage from "../../components/cover-image";
import { TintedCover } from "../../components/tinted-cover";
import type { Series } from "../../services/db/schema";
import { chapterCountLabel } from "../../services/serial-scrapers";
import type { SeriesChapterLength } from "../../services/stats/what-if";
import { type CardFieldId, CardFieldSlot, DEFAULT_CARD_FIELDS } from "./card-fields";
import { SelectionPip } from "./selection-pip";
import { SeriesCardTime } from "./series-reading-time";
import { useLongPress } from "./use-long-press";

interface SeriesCardProps {
	series: Series;
	chapterCount: number | undefined;
	chapterLengths: readonly SeriesChapterLength[] | undefined;
	onOpen: () => void;
	onMenu: () => void;
	/** Selection mode is active: a tap picks this series instead of opening it, as Ctrl / Cmd-click always does. */
	selectable?: boolean;
	selected?: boolean;
	onToggle?: () => void;
	/** The book cards' fields; a serial fills author and time left, the others take no line. */
	fields?: readonly CardFieldId[];
}

const SeriesCard: React.FC<SeriesCardProps> = ({
	series,
	chapterCount,
	chapterLengths,
	onOpen,
	onMenu,
	selectable = false,
	selected = false,
	onToggle,
	fields = DEFAULT_CARD_FIELDS.grid,
}) => {
	const handlers = useLongPress({
		onTap: (e) => {
			if (onToggle && (selectable || e.ctrlKey || e.metaKey)) onToggle();
			else onOpen();
		},
		onMenu,
		enabled: !selectable,
	});
	const id = useId();
	const chaptersId = `${id}-chapters`;
	const detailsId = `${id}-details`;
	const hasChapterBadge = chapterCount !== undefined;

	return (
		<button
			type="button"
			aria-label={series.title}
			aria-pressed={selectable ? selected : undefined}
			data-selected={selectable && selected ? "true" : undefined}
			// The details wrapper always renders; its lines come and go with the data.
			aria-describedby={hasChapterBadge ? `${chaptersId} ${detailsId}` : detailsId}
			className="flex w-full select-none flex-col rounded-sm border-0 bg-transparent p-0 text-left text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:opacity-70"
			style={{ WebkitTouchCallout: "none", cursor: "pointer" }}
			{...handlers}
		>
			{/* Cover */}
			<div className="relative aspect-2/3 w-full overflow-hidden rounded-sm border border-border bg-muted">
				<CoverImage
					src={series.coverImage}
					alt={series.title}
					fallback={<TintedCover title={series.title} />}
				/>
				{/* Chapter-count badge */}
				{hasChapterBadge && (
					<span
						id={chaptersId}
						className="absolute right-1.5 bottom-1.5 rounded-sm bg-black px-1.5 py-0.5 font-semibold text-2xs text-white"
					>
						{chapterCountLabel(chapterCount)}
					</span>
				)}
				{selectable && (
					<>
						{!selected && <div className="absolute inset-0 bg-background/60" />}
						<SelectionPip
							selected={selected}
							className={cn("absolute top-1.5 left-1.5", !selected && "bg-background/80")}
						/>
					</>
				)}
			</div>

			<div className="px-0.5 pt-2">
				<div className={CARD_TITLE}>{series.title}</div>
				<div id={detailsId}>
					{fields.map((field) =>
						field === "progress" ? null : (
							<CardFieldSlot key={field} surface="grid" field={field}>
								{field === "author" && series.author && (
									<span className="truncate text-muted-foreground">{series.author}</span>
								)}
								{field === "timeLeft" && (
									<SeriesCardTime
										chapters={chapterLengths}
										className="truncate text-muted-foreground tabular-nums"
									/>
								)}
							</CardFieldSlot>
						),
					)}
				</div>
			</div>
		</button>
	);
};

export default SeriesCard;
