import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { Cloud, HardDriveDownload, Loader2, X } from "lucide-react";
import type React from "react";
import {
	type DownloadTotal,
	sizeLabel,
	useDownloadSizeConfirm,
} from "@/components/download-size-confirm";
import { toast } from "@/components/toast";
import { NO_PROGRESS, type SequentialProgress } from "@/services/batch/run-sequential";
import {
	collectionOfflineSplit,
	KeepRefused,
	keepCollectionOffline,
	STREAM_CHECK_FAILED,
	type StayedBook,
	StreamCheckFailed,
	streamCollectionAgain,
} from "@/services/connectors/collection-offline";
import type { StreamBlock } from "@/services/connectors/streamed-book";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import type { Book, Collection } from "@/services/db/schema";
import { canKeepOriginals } from "@/services/originals";
import { bookTitle } from "@/utils/entry-title";
import { formatCount } from "@/utils/format-number";
import type { DetailAction } from "../_shared/detail-shell";
import {
	isKeepBusy,
	keepFailedMessage,
	keepOfflineRuns,
	keepRefusedMessage,
} from "./keep-offline-row";
import { createRunStore } from "./run-store";

type Action = "keep" | "free";

type Failure = { id: string; title: string; reason: string };

type Stayed = { id: string; title: string; why: StreamBlock };

type RunState =
	| { kind: "idle" }
	| { kind: "running"; action: Action; progress: SequentialProgress; size: DownloadTotal | null }
	| { kind: "done"; action: Action; failures: Failure[]; stayed: Stayed[]; error: string | null };

/** Per collection id: a run goes on when its page is left. */
export const collectionOfflineRuns = createRunStore<RunState>({ kind: "idle" });

const keepError = (err: unknown) =>
	err instanceof KeepRefused
		? keepRefusedMessage(err.outcome)
		: keepFailedMessage(err instanceof Error ? err.message : "");

const FAILED_HEADING: Record<Action, string> = { keep: "downloaded", free: "freed" };

const STAYED_WHY: Record<StreamBlock, string> = {
	cbr: "a CBR comic can't be read from your storage",
	"too-large": "the file is too large to read through from your storage",
	"no-ranges": "your storage only hands out whole files",
};

const STREAM_CHECK_WHY: Record<string, string> = {
	SOURCE_NOT_FOUND: "The file is no longer in your storage, so it stays on this device.",
	SOURCE_NOT_SET_UP:
		"This connection isn't set up on this device, so it stays here. Add its keys in Settings → Your storage.",
	SOURCE_LOGIN_NEEDED:
		"Your storage needs a name and password, so it stays on this device. Add them in Settings → Your storage.",
	SOURCE_LOGIN_REJECTED:
		"Your storage turned down the login, so it stays on this device. Check it in Settings → Your storage.",
};

function freeError(err: unknown): string {
	if (!(err instanceof Error) || err.message !== STREAM_CHECK_FAILED)
		return "The file could not be removed. Try again.";
	const why = err instanceof StreamCheckFailed ? err.why : "";
	return STREAM_CHECK_WHY[why] ?? "Your storage could not be reached, so it stays on this device.";
}

const booksStayed = (count: number) =>
	`${count === 1 ? "1 book stays" : `${count} books stay`} on this device because ${count === 1 ? "it can't" : "they can't"} stream`;

function finish(
	collection: Collection,
	action: Action,
	failures: { item: Book; reason: string }[],
	error: string | null = null,
	stayedBooks: readonly StayedBook[] = [],
	cancelled = false,
) {
	const stayed = stayedBooks.map(({ item, why }) => ({ id: item.id, title: bookTitle(item), why }));
	collectionOfflineRuns.set(collection.id, {
		kind: "done",
		action,
		failures: failures.map(({ item, reason }) => ({ id: item.id, title: item.title, reason })),
		stayed,
		error,
	});
	const heading = action === "keep" ? "Download all" : "Stream all";
	const notDone =
		failures.length > 0
			? `${failures.length === 1 ? "1 book was" : `${failures.length} books were`} not ${FAILED_HEADING[action]}`
			: null;
	const stays = stayed.length > 0 ? booksStayed(stayed.length) : null;
	// A page still open lists what went wrong itself; a page left meanwhile gets a toast instead.
	if ((error || notDone || stays) && collectionOfflineRuns.isWatched(collection.id)) return;
	if (error) toast.error(`${heading} in ${collection.name} stopped: ${error}`);
	else if (notDone || stays)
		toast.warning(
			`${heading} in ${collection.name} finished. ${[notDone, stays].filter(Boolean).join(". ")}. The collection lists why.`,
		);
	else if (!cancelled) toast.success(`${heading} in ${collection.name} finished`);
}

async function downloadAll(
	collection: Collection,
	books: readonly Book[],
	confirmSize: (total: DownloadTotal) => Promise<boolean>,
) {
	const key = collection.id;
	if (collectionOfflineRuns.get(key).kind === "running") return;
	const controller = collectionOfflineRuns.begin(key);
	// A book kept on its own already is left to that download; the rest are held so
	// Book details and the entry menu can't start a second download of them.
	const held = books.filter((book) => !isKeepBusy(keepOfflineRuns.get(book.id).kind));
	const release = (book: Book) => {
		if (keepOfflineRuns.get(book.id).kind === "inDownloadAll")
			keepOfflineRuns.set(book.id, { kind: "idle" });
	};
	for (const book of held) keepOfflineRuns.set(book.id, { kind: "inDownloadAll" });
	let size: DownloadTotal | null = null;
	collectionOfflineRuns.set(key, { kind: "running", action: "keep", progress: NO_PROGRESS, size });
	try {
		const result = await keepCollectionOffline(held, {
			signal: controller.signal,
			describeError: keepError,
			confirmSize: (total) => {
				size = total;
				return confirmSize(total);
			},
			onProgress: (progress) => {
				for (const book of held.slice(0, progress.done)) release(book);
				collectionOfflineRuns.set(key, { kind: "running", action: "keep", progress, size });
			},
		});
		finish(collection, "keep", result.failures, null, [], result.cancelled);
	} catch (err) {
		const cancelled = controller.signal.aborted;
		finish(collection, "keep", [], cancelled ? null : keepError(err), [], cancelled);
	} finally {
		for (const book of held) release(book);
	}
}

async function freeAll(collection: Collection, books: readonly Book[]) {
	const key = collection.id;
	if (collectionOfflineRuns.get(key).kind === "running") return;
	collectionOfflineRuns.set(key, {
		kind: "running",
		action: "free",
		progress: NO_PROGRESS,
		size: null,
	});
	const result = await streamCollectionAgain(books, {
		describeError: freeError,
		onProgress: (progress) =>
			collectionOfflineRuns.set(key, { kind: "running", action: "free", progress, size: null }),
	});
	finish(collection, "free", result.failures, null, result.stayed);
}

export type CollectionDownloadAll = {
	/** Download all while some books stream, Cancel download while it runs. */
	actions: DetailAction[];
	/** Frees the downloaded books again; it lives in the edit page, not with the main actions. */
	streamAll: (DetailAction & { kept: number; total: number }) | null;
	/** The run's progress, or how the last one ended when something went wrong; null otherwise. */
	status: React.ReactNode;
	dialog: React.ReactNode;
};

const NONE: CollectionDownloadAll = { actions: [], streamAll: null, status: null, dialog: null };

/**
 * On a collection imported from the user's storage: Download all keeps every
 * streamed book on this device, Stream all frees them again. A run goes on
 * when the page is left, and the page shows it again on the way back.
 */
export function useCollectionDownloadAll(
	collection: Collection | undefined,
	books: readonly Book[],
): CollectionDownloadAll {
	const { data: connections } = connectorHooks.useConnections();
	const state = collectionOfflineRuns.useRun(collection?.id ?? "");
	const sizeConfirm = useDownloadSizeConfirm();
	if (!collection?.sourceConnectorId || !collection.sourcePath || !canKeepOriginals()) return NONE;
	// Assumed connected while the connections load, so the button does not pop in after.
	const { streamed, kept } = collectionOfflineSplit(
		books,
		connections ?? [{ id: collection.sourceConnectorId, connectedHere: true }],
	);
	const isLoading = connections === undefined;
	const running = state.kind === "running" ? state.action : null;
	// Every kept book already said it can't stream, so another Stream all would do nothing.
	const allStayed =
		state.kind === "done" &&
		state.action === "free" &&
		!state.error &&
		state.stayed.length >= kept.length;
	const actions: DetailAction[] =
		running === "keep"
			? [
					{
						label: "Cancel download",
						icon: X,
						onClick: () => collectionOfflineRuns.abort(collection.id),
					},
				]
			: !running && streamed.length > 0
				? [
						{
							label: "Download all",
							hint: streamed.length === 1 ? "1 book" : `${formatCount(streamed.length)} books`,
							isTonal: true,
							icon: HardDriveDownload,
							disabled: isLoading,
							onClick: () => void downloadAll(collection, streamed, sizeConfirm.confirmSize),
						},
					]
				: [];
	const streamAll =
		running === "free" || (kept.length > 0 && !allStayed)
			? {
					label: "Stream all",
					icon: Cloud,
					kept: kept.length,
					total: streamed.length + kept.length,
					loading: running === "free",
					disabled: isLoading || running === "keep",
					onClick: () => void freeAll(collection, kept),
				}
			: null;
	return {
		actions,
		streamAll,
		status: <RunStatus state={state} />,
		dialog: sizeConfirm.dialog,
	};
}

/** The edit page's row: frees the space of the downloaded books, which then stream again. */
export function CollectionStreamAllRow({
	collection,
	books,
}: {
	collection: Collection;
	books: readonly Book[];
}) {
	const { streamAll, status } = useCollectionDownloadAll(collection, books);
	return (
		<>
			{streamAll && (
				<div className="flex items-center justify-between gap-3">
					<div className="min-w-0">
						<p className="m-0 font-medium text-sm">Downloaded books</p>
						<p className="m-0 text-muted-foreground text-xs">
							{streamAll.kept === streamAll.total
								? streamAll.kept === 1
									? "Its book is on this device."
									: `All ${streamAll.kept} books are on this device.`
								: `${streamAll.kept} of ${streamAll.total} books are on this device.`}
						</p>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={streamAll.disabled || streamAll.loading}
						onClick={streamAll.onClick}
					>
						{streamAll.loading ? (
							<Loader2 className="animate-spin" aria-hidden="true" />
						) : (
							<Cloud aria-hidden="true" />
						)}
						Stream all
					</Button>
				</div>
			)}
			{status}
		</>
	);
}

function runningText(state: Extract<RunState, { kind: "running" }>): string {
	const { done, total, current } = state.progress;
	if (total === 0)
		return state.action === "keep" ? "Checking the size and free space…" : "Freeing…";
	const verb = state.action === "keep" ? "Downloading" : "Freeing";
	const size = state.size ? ` (${sizeLabel(state.size)})` : "";
	return `${verb} ${Math.min(done + 1, total)} of ${total}${size}${current ? ` · ${current}` : ""}`;
}

function RunStatus({ state }: { state: RunState }) {
	if (state.kind === "idle") return null;
	if (state.kind === "running") {
		const text = runningText(state);
		return (
			<div className="mt-4 flex flex-col gap-2" data-testid="collection-offline">
				<p className="m-0 flex items-start gap-2 text-muted-foreground text-sm">
					<HardDriveDownload className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
					<span aria-live="polite">{text}</span>
				</p>
				{state.progress.total > 0 && (
					<Progress
						value={(state.progress.done / state.progress.total) * 100}
						aria-label={state.action === "keep" ? "Download all progress" : "Stream all progress"}
						aria-valuetext={text}
					/>
				)}
			</div>
		);
	}
	const hasFailures = !!state.error || state.failures.length > 0;
	const hasStayed = !state.error && state.stayed.length > 0;
	if (!hasFailures && !hasStayed) return null;
	return (
		<div className="mt-4 flex flex-col gap-2" data-testid="collection-offline">
			{hasFailures && (
				<div role="alert" className="text-destructive text-sm">
					{state.error ?? (
						<>
							<p className="m-0">
								{state.failures.length === 1 ? "1 book was" : `${state.failures.length} books were`}{" "}
								not {FAILED_HEADING[state.action]}:
							</p>
							<ul className="mt-1 mb-0 list-disc pl-5">
								{state.failures.map((failure) => (
									<li key={failure.id}>
										{failure.title}: {failure.reason}
									</li>
								))}
							</ul>
						</>
					)}
				</div>
			)}
			{hasStayed && (
				<div className="text-muted-foreground text-sm" data-testid="collection-offline-stayed">
					<p className="m-0">{booksStayed(state.stayed.length)}:</p>
					<ul className="mt-1 mb-0 list-disc pl-5">
						{state.stayed.map((book) => (
							<li key={book.id}>
								{book.title}: {STAYED_WHY[book.why]}
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
