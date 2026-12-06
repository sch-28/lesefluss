import { Progress } from "@lesefluss/ui/progress";
import { Switch } from "@lesefluss/ui/switch";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useCallback, useId, useState, useSyncExternalStore } from "react";
import { Card } from "@/components/card";
import { type DownloadTotal, useDownloadSizeConfirm } from "@/components/download-size-confirm";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { ReservedCard } from "@/components/reserved-card";
import { toast } from "@/components/toast";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import type { AttachOutcome } from "@/services/book-import/page-book-link";
import { storageBytesOf } from "@/services/connectors/collection-offline";
import {
	hasStoragePlace,
	keepBookOffline,
	stopKeepingOffline,
	storageReachOf,
} from "@/services/connectors/streamed-book";
import { bookKeys, storageFileKeys, syncKeys } from "@/services/db/hooks/query-keys";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import type { Book } from "@/services/db/schema";
import { canKeepOriginals } from "@/services/originals";
import {
	getUploadView,
	originalFileBytes,
	subscribeUploads,
} from "@/services/sync/original-upload";
import { formatBytePair, formatBytes } from "@/utils/format-bytes";
import { ERROR_TOASTS } from "./import-errors";
import { createRunStore } from "./run-store";

type KeepState =
	| { kind: "idle" }
	| { kind: "downloading"; received: number; total: number }
	| { kind: "adding"; pct: number }
	/** Held by its collection's Download all, which downloads it and can cancel it. */
	| { kind: "inDownloadAll" }
	| { kind: "failed"; message: string };

/** A book whose file is on its way here already, so a second download must not start. */
export const isKeepBusy = (kind: KeepState["kind"]) =>
	kind === "downloading" || kind === "adding" || kind === "inDownloadAll";

const REFUSED: Record<Exclude<AttachOutcome, "attached">, string> = {
	different: "The file in your storage isn't this book any more. Nothing was kept.",
	gone: "This book is no longer in your library, so nothing was kept.",
};

export function keepRefusedMessage(outcome: Exclude<AttachOutcome, "attached">): string {
	return REFUSED[outcome];
}

/** Why Keep offline failed, ending once on "Nothing was kept" in place of the import message's "Nothing was saved" and any advice after it. */
export function keepFailedMessage(code: string): string {
	const why = (ERROR_TOASTS[code]?.msg ?? "The download didn't finish").replace(
		/\. Nothing was saved\b.*$/,
		"",
	);
	return `${why}. Nothing was kept.`;
}

function useIsUploading(bookId: string): boolean {
	const view = useCallback(() => {
		const phase = getUploadView(bookId)?.phase;
		return phase === "preparing" || phase === "uploading" || phase === "paused";
	}, [bookId]);
	return useSyncExternalStore(subscribeUploads, view, view);
}

/** Per book id: a download goes on when Book details is left, and shows again on the way back. */
export const keepOfflineRuns = createRunStore<KeepState>({ kind: "idle" });

/** What the book's file in the user's storage weighs; null when the storage can't say. */
export function storageSizeQuery(book: Book) {
	return {
		queryKey: storageFileKeys.size(book.id),
		queryFn: async () => {
			const total = await storageBytesOf([book]);
			return total.isPartial ? null : total.bytes;
		},
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	};
}

/**
 * Keep offline for one book: its size first (asking above a gigabyte), then the
 * download. Started where no Keep offline card shows it, it reports through toasts.
 */
export async function keepOffline(
	book: Book,
	{
		confirmSize,
		queryClient,
	}: { confirmSize: (total: DownloadTotal) => Promise<boolean>; queryClient: QueryClient },
): Promise<void> {
	const key = book.id;
	if (isKeepBusy(keepOfflineRuns.get(key).kind)) return;
	const controller = keepOfflineRuns.begin(key);
	const toastId = `keep-offline:${key}`;
	// A Keep offline card that shows the run says how it ended; else a toast does.
	const announce = () => {
		if (!keepOfflineRuns.isWatched(key)) return true;
		toast.dismiss(toastId);
		return false;
	};
	keepOfflineRuns.set(key, { kind: "downloading", received: 0, total: 0 });
	const fail = (message: string) => {
		keepOfflineRuns.set(key, { kind: "failed", message });
		if (announce()) toast.error(`${book.title}: ${message}`, { id: toastId });
	};
	try {
		const bytes = await queryClient.fetchQuery(storageSizeQuery(book)).catch(() => null);
		if (controller.signal.aborted) return;
		if (bytes !== null && !(await confirmSize({ bytes, isPartial: false }))) {
			keepOfflineRuns.set(key, { kind: "idle" });
			return;
		}
		if (controller.signal.aborted) return;
		if (!keepOfflineRuns.isWatched(key))
			toast.loading(`Downloading ${book.title}…`, { id: toastId });
		const outcome = await keepBookOffline(book, {
			signal: controller.signal,
			onProgress: ({ received, total, copied }) => {
				if (controller.signal.aborted) return;
				keepOfflineRuns.set(
					key,
					copied === null
						? { kind: "downloading", received, total }
						: { kind: "adding", pct: copied },
				);
			},
		});
		if (controller.signal.aborted) {
			toast.dismiss(toastId);
			return;
		}
		await queryClient.invalidateQueries({ queryKey: bookKeys.detail(book.id) });
		if (outcome !== "attached") return fail(REFUSED[outcome]);
		keepOfflineRuns.set(key, { kind: "idle" });
		if (announce()) toast.success(`${book.title} is kept on this device`, { id: toastId });
	} catch (err) {
		if (controller.signal.aborted) {
			toast.dismiss(toastId);
			return;
		}
		const code = err instanceof Error ? err.message : "";
		if (code === "CANCELLED") keepOfflineRuns.set(key, { kind: "idle" });
		else fail(keepFailedMessage(code));
	}
}

/**
 * "Keep offline" in Book details, for a page book in the user's storage whose
 * connection is set up here: on downloads the whole file so the book reads
 * without a connection, off frees it and the book streams again.
 */
export function KeepOfflineRow({ book }: { book: Book }) {
	const reach = storageReachOf(book, connectorHooks.useConnections().data);
	if (reach === "none" || !hasStoragePlace(book) || !canKeepOriginals()) return null;
	return (
		<ReservedCard
			isPending={reach === "checking"}
			shape={<KeepOfflineCard book={book} isShape />}
			className="mt-4"
		>
			{reach === "here" ? <KeepOfflineCard book={book} className="mt-4" /> : null}
		</ReservedCard>
	);
}

function KeepOfflineCard({
	book,
	className,
	isShape = false,
}: {
	book: Book;
	className?: string;
	/** Drawn hidden for ReservedCard's height only: it asks nothing. */
	isShape?: boolean;
}) {
	const switchId = useId();
	const queryClient = useQueryClient();
	const sizeConfirm = useDownloadSizeConfirm("book");
	const state = keepOfflineRuns.useRun(isShape ? "" : book.id);
	const [isFreeing, setIsFreeing] = useState(false);
	const [freeError, setFreeError] = useState<string | null>(null);
	const isUploading = useIsUploading(book.id);
	const filePath = book.filePath ?? "";
	const { data: keptBytes } = useQuery({
		queryKey: syncKeys.originalBytes(filePath),
		queryFn: () => originalFileBytes(filePath),
		enabled: !!book.filePath && !isShape,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	const { data: storageBytes } = useQuery({
		...storageSizeQuery(book),
		enabled: !book.filePath && !isShape,
	});
	const focus = useKeepFocus<HTMLDivElement>(`${state.kind}:${!!book.filePath}`);
	const isKept = !!book.filePath;
	const isWorking = state.kind === "downloading" || state.kind === "adding";
	const isHeld = state.kind === "inDownloadAll";
	// The copy reports 100% before its fingerprint check and save, which take seconds on a big file.
	const isSaving = state.kind === "adding" && state.pct >= 100;
	const failedMessage = state.kind === "failed" ? state.message : freeError;

	const turnOn = () => {
		focus.arm();
		setFreeError(null);
		void keepOffline(book, { confirmSize: sizeConfirm.confirmSize, queryClient });
	};

	const cancel = () => {
		focus.arm();
		keepOfflineRuns.abort(book.id);
		keepOfflineRuns.set(book.id, { kind: "idle" });
	};

	const turnOff = async () => {
		focus.arm();
		setIsFreeing(true);
		setFreeError(null);
		keepOfflineRuns.set(book.id, { kind: "idle" });
		try {
			await stopKeepingOffline(book.id);
		} catch {
			setFreeError("The file could not be removed. Try again.");
		} finally {
			setIsFreeing(false);
		}
	};

	const title =
		state.kind === "downloading"
			? state.total > 0
				? `Downloading · ${formatBytePair(state.received, state.total)}`
				: "Downloading…"
			: isSaving
				? "Saving…"
				: state.kind === "adding"
					? `Adding the file · ${state.pct}%`
					: isKept && keptBytes
						? `Keep offline · ${formatBytes(keptBytes)}`
						: !isKept && storageBytes
							? `Keep offline · ${formatBytes(storageBytes)}`
							: "Keep offline";
	const progress =
		state.kind === "downloading"
			? (state.received / Math.max(1, state.total)) * 100
			: state.kind === "adding"
				? state.pct
				: null;

	return (
		<Card className={className}>
			<div ref={focus.box} className="flex flex-col gap-2" data-testid="keep-offline">
				<div className="flex items-center justify-between gap-3">
					<label
						htmlFor={switchId}
						className={`${LIST_ROW_LABEL} flex min-w-0 items-center gap-2 font-medium`}
					>
						{isSaving && (
							<Loader2
								className="size-4 shrink-0 animate-spin text-muted-foreground"
								aria-hidden="true"
							/>
						)}
						{title}
					</label>
					<Switch
						id={switchId}
						checked={isKept || isWorking || isHeld}
						disabled={isFreeing || isHeld || state.kind === "adding" || (isKept && isUploading)}
						onCheckedChange={(on) => {
							if (on) turnOn();
							else if (isWorking) cancel();
							else void turnOff();
						}}
					/>
				</div>
				{progress !== null && (
					<Progress value={progress} aria-label="Keep offline progress" aria-valuetext={title} />
				)}
				{failedMessage ? (
					<p role="alert" className="text-destructive text-sm">
						{failedMessage}
					</p>
				) : (
					<p className={LIST_ROW_SUB}>
						{isHeld
							? "Download all in its collection is downloading it; cancel it there."
							: state.kind === "downloading"
								? "Turning this off stops the download."
								: state.kind === "adding"
									? "Checks the file is this book's."
									: isKept
										? isUploading
											? "Can be turned off once the file's upload to sync is done."
											: "On this device, so it reads without a connection. Off frees the space; it then streams again."
										: "Streams as you read. Turn on to download it to this device."}
					</p>
				)}
			</div>
			{sizeConfirm.dialog}
		</Card>
	);
}
