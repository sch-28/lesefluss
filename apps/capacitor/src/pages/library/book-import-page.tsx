import { normalizeSeriesKey } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { useOverlayBack } from "@lesefluss/ui/overlay-back";
import { useBlocker, useRouter } from "@tanstack/react-router";
import { AlertTriangle, Layers, Loader2 } from "lucide-react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { formatSeriesNumber } from "../../components/collections/series-numbering";
import {
	type ImportPlace,
	type ImportQueue,
	useImportQueue,
} from "../../contexts/import-staging-context";
import type { ImportSeriesChoice, StagedImport } from "../../services/book-import";
import { queryHooks } from "../../services/db/hooks";
import { type DetectedSeries, describeImportSeries } from "../../services/series-collections";
import { BookCoverPicker } from "./book-cover-picker";
import { BookEditFields } from "./book-edit-fields";
import { finalizeEditValues } from "./book-edit-form";
import { BookEditLayout, useEditForm, useIsWideLayout } from "./book-edit-layout";
import { FindDetails, type PickedDetails } from "./find-details-dialog";
import { SeriesField } from "./series-field";
import { useAuthorSeriesSuggestion } from "./use-book-series";

/**
 * The import confirm: the edit page for a book that has no row yet. Leaves on
 * its own once the queue is empty, so a deep link to it with nothing staged
 * lands in the library.
 */
const BookImportPage: React.FC = () => {
	const queue = useImportQueue();
	const router = useRouter();
	const latest = useRef(queue);
	latest.current = queue;
	const isLeavingRef = useRef(false);
	const hasNavigatedAwayRef = useRef(false);
	const isEmpty = queue.current === null;

	useEffect(() => {
		isLeavingRef.current = isEmpty;
		if (!isEmpty || hasNavigatedAwayRef.current) return;
		if (router.history.canGoBack()) {
			router.history.back();
		} else {
			void router.navigate({ to: "/tabs/library", replace: true });
		}
	}, [isEmpty, router]);

	// Android back cancels this import, like the ✕, and the next one comes up.
	useOverlayBack(!isEmpty, queue.discard, !queue.isBusy);

	// Leaving any other way (a tab, a link) drops what is still staged: the
	// files are cache copies the reader would have no way back to.
	useBlocker({
		shouldBlockFn: () => {
			const q = latest.current;
			if (isLeavingRef.current || !q.current) return false;
			if (q.isBusy) return true;
			// The emptied queue must not also send the reader back from where they went.
			hasNavigatedAwayRef.current = true;
			q.discardAll();
			return false;
		},
	});

	if (!queue.current || !queue.initial) return null;
	return <ImportForm key={queue.position} queue={queue} initial={queue.initial} />;
};

const ImportForm: React.FC<{
	queue: ImportQueue;
	initial: NonNullable<ImportQueue["initial"]>;
}> = ({ queue, initial }) => {
	const isWide = useIsWideLayout();
	const form = useEditForm(initial);
	const staged = queue.current;
	const hint = {
		seriesName: staged?.payload.seriesName ?? null,
		seriesIndex: staged?.payload.seriesIndex ?? null,
	};
	const seriesKey = normalizeSeriesKey(hint.seriesName) || null;
	const { data: seriesState } = queryHooks.useImportSeriesState(seriesKey);
	const { data: collections = [] } = queryHooks.useCollections();
	// Null until the reader touches the row: the file's series then stands as detected.
	const [seriesChoice, setSeriesChoice] = useState<ImportSeriesChoice | null>(null);
	const suggestion = useAuthorSeriesSuggestion("", form.values.author);
	const [seriesFieldKey, setSeriesFieldKey] = useState(0);
	const [pickedCover, setPickedCover] = useState<string | null>(null);
	const applyDetails = ({ cover: found, ...details }: PickedDetails) => {
		for (const key of ["title", "author", "description"] as const) {
			const value = details[key];
			if (value !== undefined) form.set(key, value);
		}
		if (found) setPickedCover(found);
	};
	if (!staged) return null;
	const { payload, extras } = staged;
	const cover = pickedCover ?? payload.coverImage ?? null;
	const detected = seriesState ? describeImportSeries(hint, seriesState) : null;
	const isSeriesLoading = seriesKey !== null && !seriesState;
	const { targetCollectionId, targetSlot } = staged;
	const isSeriesTarget = collections.find((c) => c.id === targetCollectionId)?.seriesKey != null;
	// Started from an empty number of a series: the book is offered at that number.
	const slotChoice: ImportSeriesChoice | null =
		isSeriesTarget && targetSlot
			? { kind: "collection", collectionId: targetSlot.collectionId, index: targetSlot.index }
			: null;
	const choice = seriesChoice ?? slotChoice ?? defaultSeriesChoice(detected);
	const offered = seriesKey === null && choice.kind === "none" ? suggestion : null;

	return (
		<BookEditLayout
			title="Add book"
			status={queue.total > 1 ? `${queue.position} of ${queue.total}` : null}
			cancelLabel="Cancel import"
			saveLabel="Add to library"
			onCancel={queue.discard}
			onSave={() => {
				const values = finalizeEditValues(form.values, form.tagDraft);
				if (values.title) {
					const series = seriesChoice ?? slotChoice ?? undefined;
					const place =
						isSeriesTarget && seriesChoice ? placeOf(seriesChoice, detected, staged) : undefined;
					queue.commit(values, series, pickedCover, place);
				}
			}}
			canSave={form.values.title.trim().length > 0 && !queue.isCheckingAttach}
			isSaving={queue.isCommitting}
			isBusy={queue.isBusy}
		>
			<div
				className="flex flex-col gap-4"
				data-alternative-state={
					queue.isCheckingAttach ? "checking" : queue.attachCandidate ? "offered" : "none"
				}
			>
				{queue.isCheckingAttach && (
					<p className="m-0 text-muted-foreground text-sm">Checking your library…</p>
				)}
				{queue.attachHint && (
					<div
						className="flex items-center gap-3 rounded-xl border border-border p-4"
						data-testid="import-attach-notice"
					>
						<p className="m-0 min-w-0 flex-1 text-sm">{queue.attachHint}</p>
						<Button disabled={queue.isBusy} onClick={queue.attach}>
							{queue.isAttaching && <Loader2 className="size-4 animate-spin" />}
							Attach
						</Button>
					</div>
				)}
				{queue.copyHint && (
					<div
						className="flex items-center gap-3 rounded-xl border border-warning/30 bg-warning/10 p-4 text-sm"
						role="status"
						data-testid="import-copy-notice"
					>
						<AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden />
						<p className="m-0 min-w-0 flex-1">{queue.copyHint}</p>
					</div>
				)}
				{offered && (
					<div
						className="flex items-center gap-3 rounded-xl border border-border p-4"
						data-testid="import-series-suggestion"
					>
						<Layers className="size-4 shrink-0 text-muted-foreground" />
						<p className="m-0 min-w-0 flex-1 text-sm">
							More by this author are in <span className="font-medium">{offered.name}</span>
						</p>
						<Button
							variant="secondary"
							onClick={() => {
								setSeriesChoice({
									kind: "collection",
									collectionId: offered.collectionId,
									index: offered.index,
								});
								setSeriesFieldKey((k) => k + 1);
							}}
						>
							{`Add as ${formatSeriesNumber(offered.index)}`}
						</Button>
					</div>
				)}
				<BookEditFields
					form={form}
					isWide={isWide}
					cover={cover}
					format={payload.fileFormat}
					facts={["New"]}
					findDetails={
						<FindDetails
							own={{
								title: form.values.title,
								author: form.values.author,
								description: form.values.description,
								hasCover: cover != null,
							}}
							cover={cover}
							onApply={applyDetails}
						/>
					}
					coverControls={
						<BookCoverPicker
							hasCover={!!(pickedCover ?? payload.coverImage)}
							hasCustomCover={pickedCover !== null}
							hasBookCover={!!payload.coverImage}
							onPick={setPickedCover}
						/>
					}
					fileLanguage={extras.language ?? payload.language ?? null}
					series={
						isSeriesLoading ? null : (
							<SeriesField
								// Remounts when the suggestion picks for it, so its own # text follows.
								key={`${seriesFieldKey}-${slotChoice !== null}`}
								choice={choice}
								onChange={setSeriesChoice}
								collections={collections}
								detected={detected}
							/>
						)
					}
				/>
			</div>
		</BookEditLayout>
	);
};

/** Where a series row the reader changed puts the book in the series the import was started from. */
export function placeOf(
	choice: ImportSeriesChoice,
	detected: DetectedSeries | null,
	{ targetCollectionId, targetSlot }: StagedImport,
): ImportPlace | undefined {
	if (!targetCollectionId || choice.kind === "none" || choice.kind === "new") return "elsewhere";
	const picked = choice.kind === "detected" ? detected?.collectionId : choice.collectionId;
	if (picked !== targetCollectionId) return "elsewhere";
	if (choice.index === null) return "end";
	if (choice.index === targetSlot?.index) return targetSlot;
	return { kind: "number", collectionId: targetCollectionId, index: choice.index };
}

function defaultSeriesChoice(detected: DetectedSeries | null): ImportSeriesChoice {
	if (!detected || detected.status.kind === "dismissed") return { kind: "none" };
	return { kind: "detected", index: detected.index };
}

export default BookImportPage;
