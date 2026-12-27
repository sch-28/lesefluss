import type { ReadingList } from "@lesefluss/book-import/reading-list/cbl";
import type { CollectionDisplay } from "@lesefluss/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "../../../components/toast";
import type { SeriesPlan } from "../../../pages/library/book-edit-form";
import { log } from "../../../utils/log";
import { createReadingListCollection } from "../../reading-list-import";
import {
	applyBookSeriesPlan,
	moveBooksToSeries,
	scheduleCollectionReconcile,
} from "../../series-collections";
import { scheduleSyncPush } from "../../sync";
import { errorMessage, reportEvent } from "../../telemetry";
import { queries } from "../queries";
import type { EntryOrder } from "../queries/collection-entries";
import type { CollectionEdit, MembershipOrder } from "../queries/collections";
import type { Collection } from "../schema";
import { collectionKeys } from "./query-keys";

function useCollections() {
	return useQuery({ queryKey: collectionKeys.all, queryFn: () => queries.getCollections() });
}

function useCollectionBookIds(collectionId: string | null) {
	return useQuery({
		queryKey: collectionKeys.members(collectionId ?? ""),
		queryFn: () => queries.getCollectionBookIds(collectionId ?? ""),
		enabled: collectionId !== null,
	});
}

function useCollectionMemberships() {
	return useQuery({
		queryKey: collectionKeys.memberships,
		queryFn: () => queries.getCollectionMemberships(),
	});
}

function useMembershipDetails() {
	return useQuery({
		queryKey: collectionKeys.membershipDetails,
		queryFn: () => queries.getMembershipDetails(),
	});
}

function useSeriesMemberships() {
	return useQuery({
		queryKey: collectionKeys.seriesMemberships,
		queryFn: () => queries.getSeriesMemberships(),
	});
}

/** Members with their #N, for the bulk sheet's numbering preview. */
function useCollectionMembers(collectionId: string | null) {
	return useQuery({
		queryKey: collectionKeys.memberRows(collectionId ?? ""),
		queryFn: () => queries.getCollectionMembers(collectionId ?? ""),
		enabled: collectionId !== null,
	});
}

/** Entries without a book, in #N order. */
function useCollectionEntries(collectionId: string | null) {
	return useQuery({
		queryKey: collectionKeys.entries(collectionId ?? ""),
		queryFn: () => queries.getCollectionEntries(collectionId ?? ""),
		enabled: collectionId !== null,
	});
}

function useCollectionIdsForBook(bookId: string | null) {
	return useQuery({
		queryKey: collectionKeys.ofBook(bookId ?? ""),
		queryFn: () => queries.getCollectionIdsForBook(bookId ?? ""),
		enabled: bookId !== null,
	});
}

function useSeriesMembershipForBook(bookId: string) {
	return useQuery({
		queryKey: collectionKeys.seriesOfBook(bookId),
		queryFn: () => queries.getSeriesMembershipForBook(bookId),
		enabled: bookId !== "",
	});
}

function useImportSeriesState(seriesKey: string | null) {
	return useQuery({
		queryKey: collectionKeys.importSeries(seriesKey ?? ""),
		queryFn: () => queries.getImportSeriesState(seriesKey ?? ""),
		enabled: seriesKey !== null,
	});
}

function useSaveBookSeries() {
	return useCollectionMutation(async (vars: { bookId: string; plan: SeriesPlan }) => {
		await applyBookSeriesPlan(vars.bookId, vars.plan);
		// A series set by hand links a reading list's entry as a file's series does.
		void scheduleCollectionReconcile();
	});
}

// LESE-125.19 was a silent no-op on Android that never reproduced on web; the
// telemetry event is how the next occurrence on a no-account device shows its cause.
export function reportCollectionWriteError(err: unknown) {
	log.warn("collections", "collection write failed:", err);
	reportEvent("collection_write_error", { message: errorMessage(err) });
	toast.error("Couldn't save the collection");
}

function useCollectionMutation<T, R>(mutationFn: (vars: T) => Promise<R>) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn,
		// Returned so a caller's own onSuccess (opening a new collection) runs on fresh data.
		onSuccess: () => {
			scheduleSyncPush();
			return qc.invalidateQueries({ queryKey: collectionKeys.all });
		},
		onError: reportCollectionWriteError,
	});
}

/** Make a previewed reading list an ordered collection; the caller says what a refusal means. */
function useImportReadingList() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (list: Pick<ReadingList, "name" | "entries">) => createReadingListCollection(list),
		onSuccess: () => {
			scheduleSyncPush();
			return qc.invalidateQueries({ queryKey: collectionKeys.all });
		},
	});
}

function useCreateCollection() {
	return useCollectionMutation((name: string) => queries.createCollection(name));
}

function useCreateCollectionWithBooks() {
	return useCollectionMutation(
		(vars: { name: string; bookIds: readonly string[]; ordered?: boolean; series?: boolean }) =>
			queries.createCollectionWithBooks(vars.name, vars.bookIds, {
				ordered: vars.ordered,
				series: vars.series,
			}),
	);
}

function useEditCollection() {
	return useCollectionMutation((vars: { id: string; edit: CollectionEdit }) =>
		queries.editCollection(vars.id, vars.edit),
	);
}

function useRenameCollection() {
	return useCollectionMutation((vars: { id: string; name: string }) =>
		queries.renameCollection(vars.id, vars.name),
	);
}

function useSetCollectionView() {
	return useCollectionMutation((vars: { id: string; view: string | null }) =>
		queries.setCollectionView(vars.id, vars.view),
	);
}

function useSetCollectionDisplay() {
	return useCollectionMutation((vars: { id: string; display: CollectionDisplay | null }) =>
		queries.setCollectionDisplay(vars.id, vars.display),
	);
}

function useMoveCollection() {
	return useCollectionMutation((vars: { id: string; toIndex: number }) =>
		queries.moveCollection(vars.id, vars.toIndex),
	);
}

function useDeleteCollection() {
	return useCollectionMutation((id: string) => queries.deleteCollection(id));
}

function useAddBooksToCollection() {
	return useCollectionMutation((vars: { collectionId: string; bookIds: string[] }) =>
		queries.addBooksToCollection(vars.collectionId, vars.bookIds),
	);
}

export type NumberedTarget =
	| { collectionId: string }
	| { newSeries: string }
	| { emptiedSeries: { collectionId: string; seriesKey: string } };

async function resolveNumberedTarget(target: NumberedTarget): Promise<string> {
	if ("collectionId" in target) return target.collectionId;
	if ("newSeries" in target) return (await queries.createSeriesCollection(target.newSeries)).id;
	const { collectionId, seriesKey } = target.emptiedSeries;
	await queries.restoreEmptiedSeries(collectionId, seriesKey);
	return collectionId;
}

/** The bulk sheet's Set #N apply: membership and numbers in one write, into a
 *  collection or a series created for it. */
function useAddNumberedBooks() {
	return useCollectionMutation(
		async (vars: {
			target: NumberedTarget;
			numbers: ReadonlyMap<string, number | null>;
			/** A series target: the books leave every other series. */
			isSeries?: boolean;
		}) => {
			const collectionId = await resolveNumberedTarget(vars.target);
			if (vars.isSeries) {
				await moveBooksToSeries(collectionId, vars.numbers);
				void scheduleCollectionReconcile();
			} else {
				await queries.addBooksToCollection(
					collectionId,
					[...vars.numbers.keys()],
					undefined,
					vars.numbers,
				);
			}
			return collectionId;
		},
	);
}

function useReorderCollection() {
	return useCollectionMutation(
		async (vars: { collectionId: string; order: MembershipOrder[]; entries?: EntryOrder[] }) => {
			await queries.setMembershipOrder(vars.collectionId, vars.order);
			if (vars.entries?.length) await queries.setEntryOrder(vars.entries);
		},
	);
}

function useRemoveCollectionEntry() {
	return useCollectionMutation((id: string) => queries.removeCollectionEntry(id));
}

function useRemoveBooksFromCollection() {
	return useCollectionMutation((vars: { collectionId: string; bookIds: string[] }) =>
		queries.removeBooksFromCollection(vars.collectionId, vars.bookIds),
	);
}

/** Undo of a removal: revives the same rows, which kept their #N and position. */
function useRestoreBooksToCollection() {
	return useCollectionMutation(
		async ({ collection, bookIds }: { collection: RemovedFrom; bookIds: string[] }) => {
			const { id, seriesKey, coverBookId, coverImage } = collection;
			// Taking a series' last book out deleted the series.
			if (seriesKey)
				await queries.restoreEmptiedSeries(id, seriesKey, undefined, { coverBookId, coverImage });
			await queries.addBooksToCollection(id, bookIds);
		},
	);
}

/**
 * Takes one book or entry out of a collection, with an Undo toast. Undo revives the same row,
 * which kept its #N and position; collection rows sync newest-wins, so it beats the removal.
 */
function useRemoveFromCollection() {
	const removeBooks = useRemoveBooksFromCollection();
	const removeEntry = useRemoveCollectionEntry();
	const restoreBooks = useRestoreBooksToCollection();
	const restoreEntry = useCollectionMutation((id: string) => queries.restoreCollectionEntry(id));
	return (
		collection: RemovedFrom,
		item: { title: string } & ({ bookId: string } | { entryId: string }),
	) => {
		const [removed, undo] =
			"bookId" in item
				? [
						removeBooks.mutateAsync({ collectionId: collection.id, bookIds: [item.bookId] }),
						() => restoreBooks.mutate({ collection, bookIds: [item.bookId] }),
					]
				: [removeEntry.mutateAsync(item.entryId), () => restoreEntry.mutate(item.entryId)];
		// Not a per-call onSuccess: that is lost once the page unmounts, as after a series' last book.
		removed.then(
			() =>
				toast.success(`Removed "${item.title}" from ${collection.name}`, {
					action: { label: "Undo", onClick: undo },
				}),
			() => {},
		);
	};
}

type RemovedFrom = Pick<Collection, "id" | "name" | "seriesKey" | "coverBookId" | "coverImage">;

export const collectionHooks = {
	useRemoveFromCollection,
	useRestoreBooksToCollection,
	useCollections,
	useCollectionEntries,
	useCollectionBookIds,
	useCollectionIdsForBook,
	useCollectionMemberships,
	useMembershipDetails,
	useSeriesMemberships,
	useCollectionMembers,
	useAddNumberedBooks,
	useCreateCollection,
	useCreateCollectionWithBooks,
	useEditCollection,
	useRenameCollection,
	useSetCollectionView,
	useSetCollectionDisplay,
	useImportReadingList,
	useMoveCollection,
	useDeleteCollection,
	useAddBooksToCollection,
	useRemoveBooksFromCollection,
	useReorderCollection,
	useSeriesMembershipForBook,
	useSaveBookSeries,
	useImportSeriesState,
};
