import type React from "react";
import { useEffect, useId, useState } from "react";
import { bookCount, bulkSummary } from "../../pages/library/bulk-summary";
import { queryHooks } from "../../services/db/hooks";
import { queries } from "../../services/db/queries";
import type { CollectionWithCount } from "../../services/db/queries/collections";
import { ConfirmDialog } from "../confirm-dialog";
import { toast } from "../toast";

type Props = {
	/** The collection to confirm; null keeps the dialog closed. */
	collection: CollectionWithCount | null;
	onClose: () => void;
	/** After the collection is gone, its books still being deleted when asked to. */
	onDeleted?: (id: string) => void;
};

export function collectionDeleteText(collection: CollectionWithCount, withBooks: boolean): string {
	const lead = collection.seriesKey
		? `"${collection.name}" will be deleted, and new imports will not bring it back.`
		: `"${collection.name}" will be deleted.`;
	const books = withBooks
		? `Its ${bookCount(collection.bookCount)} ${collection.bookCount === 1 ? "is" : "are"} deleted too, on every device you sync. Files in your storage stay.`
		: "Its books stay in your library.";
	return `${lead} ${books}`;
}

/**
 * The one delete confirm for a collection or series, from every menu and the
 * edit form. Its books stay unless the reader ticks the box; they then go the
 * way a book delete goes, and nothing in the reader's storage is touched.
 */
export const CollectionDeleteConfirm: React.FC<Props> = ({ collection, onClose, onDeleted }) => {
	const checkboxId = useId();
	const [withBooks, setWithBooks] = useState(false);
	const remove = queryHooks.useDeleteCollection();
	const bulk = queryHooks.useBulkBookActions();
	const id = collection?.id;

	useEffect(() => {
		if (id) setWithBooks(false);
	}, [id]);

	const noun = collection?.seriesKey ? "series" : "collection";
	const hasBooks = (collection?.bookCount ?? 0) > 0;

	const confirm = async () => {
		if (!collection) return;
		const deleteBooks = withBooks && hasBooks;
		onClose();
		// Read before the delete: it tombstones the memberships this list comes from.
		const bookIds = deleteBooks ? new Set(await queries.getCollectionBookIds(collection.id)) : null;
		remove.mutate(collection.id);
		onDeleted?.(collection.id);
		if (!bookIds || bookIds.size === 0) return;
		const books = (await queries.getBooks()).filter((book) => bookIds.has(book.id));
		const summary = bulkSummary(await bulk.run({ kind: "delete" }, books));
		if (summary.hasFailures) toast.error(summary.headline);
		else toast.success(summary.headline);
	};

	return (
		<ConfirmDialog
			open={!!collection}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			title={`Delete ${noun}?`}
			description={collection ? collectionDeleteText(collection, withBooks && hasBooks) : undefined}
			confirmLabel="Delete"
			destructive
			onConfirm={() => void confirm()}
		>
			{collection && hasBooks && (
				<label
					htmlFor={checkboxId}
					className="flex min-h-11 cursor-pointer items-center gap-3 text-sm"
				>
					<input
						id={checkboxId}
						type="checkbox"
						checked={withBooks}
						onChange={(e) => setWithBooks(e.target.checked)}
						className="size-4 shrink-0 accent-destructive"
					/>
					Also delete its {bookCount(collection.bookCount)}
				</label>
			)}
		</ConfirmDialog>
	);
};
