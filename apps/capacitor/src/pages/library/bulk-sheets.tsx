import { BOOK_STATUS_LABELS, BOOK_STATUSES } from "@lesefluss/core";
import { Star, Tag as TagIcon } from "lucide-react";
import type React from "react";
import { useRef } from "react";
import { ActionSheet } from "../../components/action-sheet";
import { CollectionPickerSheet } from "../../components/collections/collection-picker-sheet";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { chapterCountLabel } from "../../services/serial-scrapers/labels";
import BulkRatingSheet from "./bulk-rating-sheet";
import { bookCount, deleteLines, deleteTitle } from "./bulk-summary";
import BulkTagSheet from "./bulk-tag-sheet";
import { type TagSheetMode, tagPatchFor } from "./bulk-tags";
import { ExpandableTitleList } from "./expandable-title-list";
import type { BulkSheet, UseLibrarySelection } from "./use-library-selection";

type Props = {
	selection: UseLibrarySelection;
	/** Tags already in use across the library, offered alongside the selection's. */
	libraryTags: string[];
	chapterCounts: ReadonlyMap<string, number>;
};

/** Held through the close animation, so the title does not flip back to "Tags". */
function useLastTagMode(sheet: BulkSheet): TagSheetMode {
	const last = useRef<TagSheetMode>("edit");
	if (sheet === "tags") last.current = "edit";
	if (sheet === "add-tags") last.current = "add";
	if (sheet === "remove-tags") last.current = "remove";
	return last.current;
}

/** Held through the close animation, so a lone book's sheet does not flip to "0 books". */
function useHeldWhileClosed<T>(value: T, isOpen: boolean): T {
	const last = useRef(value);
	if (isOpen) last.current = value;
	return last.current;
}

/** Rises each time the overlay opens, so its contents start fresh but stay put while it closes. */
function useOpenCount(isOpen: boolean): number {
	const last = useRef({ isOpen: false, count: 0 });
	if (isOpen && !last.current.isOpen) last.current.count += 1;
	last.current.isOpen = isOpen;
	return last.current.count;
}

/** Every overlay a bulk action can open: the menu, its pickers, the delete
 *  confirm, and the summary shown when something failed. */
const BulkSheets: React.FC<Props> = ({ selection, libraryTags, chapterCounts }) => {
	// The delete confirm stays on `picked`: no shortcut deletes a lone book.
	const { picked, pickedSeries } = selection;
	const deleteSeries = pickedSeries.map((s) => ({
		title: s.title,
		chapterCount: chapterCounts.get(s.id),
	}));
	const deleteOpenCount = useOpenCount(selection.isDeleteOpen);
	const loneSeries = picked.length === 0 && deleteSeries.length === 1 ? deleteSeries[0] : null;
	const isSheetOpen = selection.sheet !== null;
	const targets = useHeldWhileClosed(selection.targets, isSheetOpen);
	const targetsInView = useHeldWhileClosed(selection.targetsInView, isSheetOpen);
	const title = bookCount(targets.length);
	const tagMode = useLastTagMode(selection.sheet);
	const pickerKind = useHeldWhileClosed(
		selection.sheet === "series" ? "series" : "collection",
		selection.sheet === "series" || selection.sheet === "collection",
	);

	return (
		<>
			<ActionSheet
				open={selection.sheet === "actions"}
				onOpenChange={(open) => {
					if (!open) selection.closeSheet();
				}}
				title={title}
				items={[
					{
						label: "Set rating",
						icon: Star,
						onSelect: () => selection.openSheet("rating"),
					},
					{
						label: "Edit tags",
						icon: TagIcon,
						onSelect: () => selection.openSheet("tags"),
					},
				]}
			/>

			<ActionSheet
				open={selection.sheet === "status"}
				onOpenChange={(open) => {
					if (!open) selection.closeSheet();
				}}
				title={title}
				items={[
					...BOOK_STATUSES.map((status) => ({
						label: BOOK_STATUS_LABELS[status],
						onSelect: () => selection.run({ kind: "status", status }),
					})),
					{
						label: "Clear status",
						onSelect: () => selection.run({ kind: "status", status: null }),
					},
				]}
			/>

			<BulkRatingSheet
				isOpen={selection.sheet === "rating"}
				count={targets.length}
				onClose={selection.closeSheet}
				onApply={(rating) => selection.run({ kind: "rating", rating })}
			/>

			<CollectionPickerSheet
				books={targetsInView}
				kind={pickerKind}
				open={selection.sheet === "collection" || selection.sheet === "series"}
				onClose={selection.closeSheet}
			/>

			<BulkTagSheet
				isOpen={
					selection.sheet === "tags" ||
					selection.sheet === "add-tags" ||
					selection.sheet === "remove-tags"
				}
				picked={targets}
				mode={tagMode}
				libraryTags={libraryTags}
				onClose={selection.closeSheet}
				onApply={(intents) =>
					selection.run({ kind: "tags", patch: (book) => tagPatchFor(book, intents) })
				}
			/>

			<ConfirmDialog
				open={selection.isDeleteOpen}
				onOpenChange={selection.setDeleteOpen}
				title={deleteTitle(picked.length, deleteSeries.length)}
				description={
					picked.length === 1 && deleteSeries.length === 0
						? `"${picked[0]?.title}" will be removed from your library.`
						: loneSeries
							? `"${loneSeries.title}" and ${seriesChaptersPhrase(loneSeries.chapterCount)} will be removed from your library.`
							: deleteSeries.length > 0
								? "These will be removed from your library, each series with all its chapters:"
								: "These will be removed from your library:"
				}
				confirmLabel="Delete"
				destructive
				onConfirm={() => selection.run({ kind: "delete" })}
			>
				{picked.length + deleteSeries.length > 1 && (
					<ExpandableTitleList
						key={deleteOpenCount}
						lines={deleteLines(
							picked.map((book) => book.title),
							deleteSeries,
						)}
					/>
				)}
			</ConfirmDialog>

			<ConfirmDialog
				open={selection.failure !== null}
				onOpenChange={(open) => {
					if (!open) selection.dismissFailure();
				}}
				title={selection.failure?.headline ?? ""}
				description={selection.failure?.detail}
				variant="info"
			/>
		</>
	);
};

export default BulkSheets;

function seriesChaptersPhrase(count: number | undefined): string {
	if (count === undefined) return "all its chapters";
	return count > 1 ? `all its ${chapterCountLabel(count)}` : `its ${chapterCountLabel(count)}`;
}
