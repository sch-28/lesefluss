import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@lesefluss/ui/alert-dialog";
import { useOverlayBack } from "@lesefluss/ui/overlay-back";
import { useQuery } from "@tanstack/react-query";
import { useBlocker, useRouter } from "@tanstack/react-router";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { formatCount } from "@/utils/format-number";
import { NotFound } from "../../components/app-shell/not-found";
import { getCatalogBook, getCoverUrl } from "../../services/catalog/client";
import { catalogKeys } from "../../services/catalog/query-keys";
import { queryHooks } from "../../services/db/hooks";
import type { Book } from "../../services/db/schema";
import { shownFormatOf } from "../../services/page-books";
import { formatDate } from "../../utils/date-utils";
import { BookCoverPicker } from "./book-cover-picker";
import { BookEditFields } from "./book-edit-fields";
import {
	type BookEditValues,
	bookToEditValues,
	editValuesToPatch,
	finalizeEditValues,
	isEditDirty,
	isSeriesDirty,
	planSeriesChange,
	type SeriesChoice,
	type SeriesMembership,
	seriesChoiceOf,
} from "./book-edit-form";
import { BookEditLayout, UnsavedMark, useEditForm, useIsWideLayout } from "./book-edit-layout";
import { FindDetails, type PickedDetails } from "./find-details-dialog";
import { SeriesField } from "./series-field";

type Props = {
	id: string;
};

const noop = () => {};

function plainText(html: string): string {
	return new DOMParser().parseFromString(html, "text/html").body.textContent?.trim() ?? "";
}

export function wordCountFact(words: number): string | null {
	if (words <= 0) return null;
	return `${formatCount(words)} words`;
}

const BookEditPage: React.FC<Props> = ({ id }) => {
	const { data: book, isPending } = queryHooks.useBook(id);
	const membership = queryHooks.useSeriesMembershipForBook(id);
	const customCover = queryHooks.useBookCustomCover(id);

	if (isPending || membership.isPending || customCover.isPending) {
		return <p className="p-6 text-center text-muted-foreground text-sm">Loading…</p>;
	}
	if (!book) {
		return (
			<NotFound
				title="Book not found"
				message="This book is no longer in your library."
				backLabel="Back to library"
				backTo="/tabs/library"
			/>
		);
	}
	return (
		<EditBookForm
			// Seeded once per book: a sync pull refreshing the row mid-edit must not
			// throw away what the reader typed.
			key={book.id}
			book={book}
			membership={membership.data ?? null}
			savedCover={customCover.data ?? null}
		/>
	);
};

const EditBookForm: React.FC<{
	book: Book;
	membership: SeriesMembership | null;
	savedCover: string | null;
}> = ({ book, membership, savedCover }) => {
	const router = useRouter();
	const isWide = useIsWideLayout();
	const [initial] = useState<BookEditValues>(() => bookToEditValues(book));
	const form = useEditForm(initial);
	const [seriesChoice, setSeriesChoice] = useState<SeriesChoice>(() => seriesChoiceOf(membership));
	const { data: collections = [] } = queryHooks.useCollections();
	const { data: library } = queryHooks.useBooks();
	const updateBook = queryHooks.useUpdateBook();
	const saveSeries = queryHooks.useSaveBookSeries();
	const setCustomCover = queryHooks.useSetBookCustomCover();
	// Undefined while untouched; null resets to the file's cover.
	const [pickedCover, setPickedCover] = useState<string | null | undefined>(undefined);
	const { data: fileCover } = queryHooks.useBookFileCover(book.id);
	// Same query as the detail page, so its description is usually cached already.
	const { data: catalogMeta } = useQuery({
		queryKey: book.catalogId ? catalogKeys.book(book.catalogId) : ["catalog", "book", "noop"],
		queryFn: ({ signal }) =>
			book.catalogId ? getCatalogBook(book.catalogId, signal) : Promise.resolve(null),
		enabled: !!book.catalogId,
	});
	const catalogDescription = useMemo(
		() =>
			(catalogMeta?.description ? plainText(catalogMeta.description) : catalogMeta?.summary) ||
			null,
		[catalogMeta],
	);

	const isCoverDirty = pickedCover !== undefined && pickedCover !== savedCover;
	const isDirty =
		isEditDirty(initial, form.values, form.tagDraft) ||
		isSeriesDirty(membership, seriesChoice) ||
		isCoverDirty;
	const isSaving = updateBook.isPending || saveSeries.isPending || setCustomCover.isPending;
	// A ref, not state: the save navigates in the same tick it finishes, before
	// a re-render could tell the blocker the changes are stored.
	const isLeavingRef = useRef(false);
	// Back during a save would prompt, then the finished save steps back again.
	useOverlayBack(isSaving, noop, false);

	const blocker = useBlocker({
		shouldBlockFn: () => isDirty && !isLeavingRef.current,
		enableBeforeUnload: () => isDirty && !isLeavingRef.current,
		withResolver: true,
	});

	// Back, not a navigation: Edit opens from the library, the detail page and
	// the reader, and back returns to whichever it was with its scroll restored.
	const leave = () => {
		if (router.history.canGoBack()) {
			router.history.back();
		} else {
			void router.navigate({
				to: "/tabs/library/book/$id",
				params: { id: book.id },
				replace: true,
			});
		}
	};

	const save = async () => {
		const values = finalizeEditValues(form.values, form.tagDraft);
		if (!values.title) return;
		try {
			await updateBook.mutateAsync({ id: book.id, values: editValuesToPatch(values) });
			const plan = planSeriesChange(membership, seriesChoice);
			if (plan.remove || plan.add) await saveSeries.mutateAsync({ bookId: book.id, plan });
			if (isCoverDirty) await setCustomCover.mutateAsync({ id: book.id, image: pickedCover });
		} catch {
			// Each mutation toasts its own failure; the form stays for a retry.
			return;
		}
		isLeavingRef.current = true;
		leave();
	};

	const applyDetails = ({ cover: found, ...details }: PickedDetails) => {
		for (const key of ["title", "author", "description"] as const) {
			const value = details[key];
			if (value !== undefined) form.set(key, value);
		}
		if (found) setPickedCover(found);
	};

	const catalogCover = book.catalogId ? getCoverUrl(book.catalogId) : null;
	const cover =
		pickedCover === undefined
			? (library?.covers.get(book.id) ?? catalogCover)
			: (pickedCover ?? fileCover ?? catalogCover);
	const facts = [wordCountFact(book.wordCount), `Added ${formatDate(book.addedAt)}`].filter(
		(f): f is string => f !== null,
	);

	return (
		<BookEditLayout
			title="Edit book"
			status={isDirty ? <UnsavedMark isWide={isWide} /> : null}
			cancelLabel="Cancel"
			saveLabel="Save"
			onCancel={leave}
			onSave={() => void save()}
			canSave={isDirty && form.values.title.trim().length > 0}
			isSaving={isSaving}
			isBusy={isSaving}
		>
			<BookEditFields
				form={form}
				isWide={isWide}
				cover={cover}
				format={shownFormatOf(book)}
				facts={facts}
				catalogDescription={catalogDescription}
				findDetails={
					<FindDetails
						own={{
							title: form.values.title,
							author: form.values.author,
							description: form.values.description ?? catalogDescription,
							hasCover: cover != null,
						}}
						cover={cover}
						onApply={applyDetails}
					/>
				}
				coverControls={
					<BookCoverPicker
						hasCover={cover != null}
						hasCustomCover={(pickedCover === undefined ? savedCover : pickedCover) !== null}
						hasBookCover={!!(fileCover ?? catalogCover)}
						onPick={setPickedCover}
					/>
				}
				progress={{
					wordCount: book.wordCount,
					wordPosition: book.wordPosition,
					finishedAt: book.finishedAt,
					firstSittingAt: book.firstSittingAt,
				}}
				series={
					<SeriesField
						choice={seriesChoice}
						onChange={(next) => {
							if (next.kind !== "detected") setSeriesChoice(next);
						}}
						collections={collections}
						bookId={book.id}
					/>
				}
			/>
			<AlertDialog
				open={blocker.status === "blocked"}
				onOpenChange={(open) => {
					if (!open) blocker.reset?.();
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Discard changes?</AlertDialogTitle>
						<AlertDialogDescription>
							Your edits to this book aren't saved yet.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Keep editing</AlertDialogCancel>
						<AlertDialogAction variant="destructive" onClick={() => blocker.proceed?.()}>
							Discard
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</BookEditLayout>
	);
};

export default BookEditPage;
