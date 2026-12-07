import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { HardDriveDownload } from "lucide-react";
import { Card } from "@/components/card";
import {
	type DownloadTotal,
	sizeLabel,
	useDownloadSizeConfirm,
} from "@/components/download-size-confirm";
import { ReservedCard } from "@/components/reserved-card";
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

function statusText(state: RunState, kept: number, streamed: number): string {
	if (state.kind === "running") {
		const { done, total, current } = state.progress;
		if (total === 0)
			return state.action === "keep" ? "Checking the size and free space…" : "Freeing…";
		const verb = state.action === "keep" ? "Downloading" : "Freeing";
		const size = state.size ? ` (${sizeLabel(state.size)})` : "";
		return `${verb} ${Math.min(done + 1, total)} of ${total}${size}${current ? ` · ${current}` : ""}`;
	}
	if (kept === 0)
		return `${streamed === 1 ? "1 book streams" : `${streamed} books stream`} from your storage as you read.`;
	if (streamed === 0) return "All its books are on this device and read without a connection.";
	return `${kept} of ${kept + streamed} books are on this device.`;
}

function finish(
	collection: Collection,
	action: Action,
	failures: { item: Book; reason: string }[],
	error: string | null = null,
	stayedBooks: readonly StayedBook[] = [],
) {
	const stayed = stayedBooks.map(({ item, why }) => ({ id: item.id, title: bookTitle(item), why }));
	collectionOfflineRuns.set(collection.id, {
		kind: "done",
		action,
		failures: failures.map(({ item, reason }) => ({ id: item.id, title: item.title, reason })),
		stayed,
		error,
	});
	// The card says how it ended; a page left meanwhile gets a toast instead.
	if (collectionOfflineRuns.isWatched(collection.id)) return;
	const heading = action === "keep" ? "Download all" : "Stream all";
	const notDone =
		failures.length > 0
			? `${failures.length === 1 ? "1 book was" : `${failures.length} books were`} not ${FAILED_HEADING[action]}`
			: null;
	const stays = stayed.length > 0 ? booksStayed(stayed.length) : null;
	if (error) toast.error(`${heading} in ${collection.name} stopped: ${error}`);
	else if (notDone || stays)
		toast.warning(
			`${heading} in ${collection.name} finished. ${[notDone, stays].filter(Boolean).join(". ")}. The collection lists why.`,
		);
	else toast.success(`${heading} in ${collection.name} finished`);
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
		finish(collection, "keep", result.failures);
	} catch (err) {
		finish(collection, "keep", [], controller.signal.aborted ? null : keepError(err));
	} finally {
		for (const book of held) release(book);
	}
}

async function streamAll(collection: Collection, books: readonly Book[]) {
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

/**
 * On a collection imported from the user's storage: Download all keeps every
 * streamed book on this device, Stream all frees them again. A run goes on
 * when the page is left, and the page shows it again on the way back.
 */
export function CollectionOfflineCard({
	collection,
	books,
}: {
	collection: Collection;
	books: readonly Book[];
}) {
	const { data: connections } = connectorHooks.useConnections();
	const state = collectionOfflineRuns.useRun(collection.id);
	const sizeConfirm = useDownloadSizeConfirm();
	if (!collection.sourceConnectorId || !collection.sourcePath || !canKeepOriginals()) return null;
	if (connections === undefined) {
		const assumed = collectionOfflineSplit(books, [
			{ id: collection.sourceConnectorId, connectedHere: true },
		]);
		return (
			<ReservedCard
				isPending
				className="mt-4"
				shape={
					<OfflineCardView
						state={state}
						streamed={assumed.streamed.length}
						kept={assumed.kept.length}
					/>
				}
			/>
		);
	}
	const { streamed, kept } = collectionOfflineSplit(books, connections);
	if (streamed.length === 0 && kept.length === 0 && state.kind !== "running") return null;
	return (
		<>
			<OfflineCardView
				className="mt-4"
				state={state}
				streamed={streamed.length}
				kept={kept.length}
				onDownloadAll={() => void downloadAll(collection, streamed, sizeConfirm.confirmSize)}
				onStreamAll={() => void streamAll(collection, kept)}
				onCancel={() => collectionOfflineRuns.abort(collection.id)}
			/>
			{sizeConfirm.dialog}
		</>
	);
}

function OfflineCardView({
	state,
	streamed,
	kept,
	className,
	onDownloadAll,
	onStreamAll,
	onCancel,
}: {
	state: RunState;
	streamed: number;
	kept: number;
	className?: string;
	onDownloadAll?: () => void;
	onStreamAll?: () => void;
	onCancel?: () => void;
}) {
	const isRunning = state.kind === "running";
	const status = statusText(state, kept, streamed);
	// Every kept book already said it can't stream, so another Stream all would do nothing.
	const allStayed =
		state.kind === "done" && state.action === "free" && !state.error && state.stayed.length >= kept;
	const actions = isRunning
		? state.action === "keep" && (
				<Button variant="outline" size="sm" onClick={onCancel}>
					Cancel
				</Button>
			)
		: (streamed > 0 || kept > 0) && (
				<>
					{streamed > 0 && (
						<Button variant="outline" size="sm" onClick={onDownloadAll}>
							Download all
						</Button>
					)}
					{kept > 0 && !allStayed && (
						<Button variant="outline" size="sm" onClick={onStreamAll}>
							Stream all
						</Button>
					)}
				</>
			);
	return (
		<Card className={className} data-testid="collection-offline">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center">
				<p className="m-0 flex min-w-0 flex-1 items-start gap-2 text-muted-foreground text-sm">
					<HardDriveDownload className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
					<span aria-live="polite">{status}</span>
				</p>
				{actions && <div className="flex flex-wrap gap-2 sm:shrink-0">{actions}</div>}
			</div>
			{isRunning && state.progress.total > 0 && (
				<Progress
					value={(state.progress.done / state.progress.total) * 100}
					aria-label={state.action === "keep" ? "Download all progress" : "Stream all progress"}
					aria-valuetext={status}
				/>
			)}
			{state.kind === "done" && (state.error || state.failures.length > 0) && (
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
			{state.kind === "done" && !state.error && state.stayed.length > 0 && (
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
		</Card>
	);
}
