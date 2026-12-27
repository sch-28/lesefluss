import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { cn } from "@lesefluss/ui/utils";
import { Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
	type CopyAccess,
	CopyAccessNotice,
	PLACEHOLDER_ACTION_WIDTH,
} from "@/components/connectors/copy-access";
import { useSyncContext } from "@/contexts/sync-context-value";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import { ERROR_TOASTS } from "@/pages/library/import-errors";
import { type AttachOutcome, addFileToPageBook } from "@/services/book-import/page-book-link";
import { pickFileFromPicker } from "@/services/book-import/sources/file-picker";
import { hasCopyPlace } from "@/services/connectors/streamed-book";
import { useCloudStorage, useSyncedFiles } from "@/services/db/hooks/use-cloud-storage";
import type { Book } from "@/services/db/schema";
import { canKeepOriginals } from "@/services/originals";
import { useIsOnline } from "@/services/social/cache";
import {
	type DownloadFailure,
	DownloadStop,
	downloadOriginalFile,
} from "@/services/sync/original-download";
import { formatBytePair, formatBytes } from "@/utils/format-bytes";

type AddState =
	| { kind: "not-here" }
	| { kind: "preparing"; pct: number | null }
	| { kind: "downloading"; received: number; total: number }
	| { kind: "refused"; outcome: Exclude<AttachOutcome, "attached"> }
	| { kind: "failed"; message: string }
	| { kind: "download-failed"; failure: DownloadFailure };

const REFUSED: Record<Exclude<AttachOutcome, "attached">, string> = {
	different: "This is a different file, not this book. Nothing was changed.",
	gone: "This book is no longer in your library, so the file wasn't added.",
};

const unbroken = (bytes: number) => formatBytes(bytes).replace(" ", "\u00a0");

export function downloadMessage(failure: DownloadFailure, isCopy: boolean): string {
	switch (failure.kind) {
		case "offline":
			return "The connection is gone. Nothing was kept.";
		case "network":
			return "The download broke off. Nothing was kept.";
		case "space":
			return failure.free === null
				? `Not enough space on this device: needs ${unbroken(failure.needed)}.`
				: `Not enough space on this device: needs ${unbroken(failure.needed)}, ${unbroken(failure.free)} free.`;
		case "mismatch":
			return "The downloaded file isn't this book. Nothing was kept.";
		case "not-synced":
			return isCopy
				? "Your friend's file isn't available to download. Add the same file from this device instead."
				: "This file isn't synced any more. Add it from this device instead.";
		case "failed":
			return "The download didn't finish. Nothing was kept.";
	}
}

/** `total` is 0 until a buddy-read copy's download names its size. */
function downloadStatus({ received, total }: { received: number; total: number }): string {
	if (total === 0) return "Downloading…";
	return received >= total
		? "Checking the file…"
		: `Downloading · ${formatBytePair(received, total)}`;
}

/**
 * The size of the account's synced copy of this book's file (null when it has
 * none); `pending` while a list is fetching, not while offline; `isListed` once a list has answered.
 */
function useSyncedCopyBytes(book: Book): {
	bytes: number | null;
	pending: boolean;
	isListed: boolean;
} {
	const { isLoggedIn } = useSyncContext();
	const enabled = isLoggedIn && !!book.sourceSha256 && canKeepOriginals();
	const listed = useSyncedFiles(enabled);
	const cloud = useCloudStorage(enabled);
	if (!enabled) return { bytes: null, pending: false, isListed: false };
	const files = listed.data ?? cloud.data?.syncedFiles;
	if (!files) return { bytes: null, pending: listed.isLoading || cloud.isLoading, isListed: false };
	const bytes = files.files.find((file) => file.sha256 === book.sourceSha256)?.bytes ?? null;
	return { bytes, pending: false, isListed: true };
}

/**
 * Why a page book's file is not here: `notConnected` when it is in the user's
 * storage, through a connection not set up on this device (`label` names it
 * when known). `copyPlace` when a copy's place in its owner's storage can't
 * be read: no connection the owner gave, no file at the path, or a place the
 * owner no longer shares with her.
 */
export type FileAway = {
	notConnected: { label: string | null } | null;
	copyPlace?: CopyAccess;
};

type Props = FileAway & { book: Book; label: string };

/**
 * The pages of a book whose file is not on this device: the kept place, a
 * download of its synced copy, a way to add the file here, and for a book in
 * the user's storage, where its connection is set up.
 */
export function PagesUnavailable({ book, label, notConnected, copyPlace }: Props) {
	const [state, setState] = useState<AddState>({ kind: "not-here" });
	const abort = useRef<AbortController | null>(null);
	useEffect(() => () => abort.current?.abort(), []);
	const { bytes: syncedBytes, pending: listPending, isListed } = useSyncedCopyBytes(book);
	const { isLoggedIn } = useSyncContext();
	// A storage copy's file is only in its owner's storage, never on the server.
	const isStorageCopy = !!copyPlace || hasCopyPlace(book);
	const downloadBytes =
		syncedBytes ?? (book.isCopy && !isStorageCopy && isLoggedIn && book.sourceSha256 ? 0 : null);
	const isElsewhere = isListed && downloadBytes === null && !book.isCopy && !notConnected;
	const isOnline = useIsOnline();
	const focus = useKeepFocus<HTMLDivElement>(`${state.kind}:${listPending}`);

	const begin = () => {
		focus.arm();
		abort.current?.abort();
		const controller = new AbortController();
		abort.current = controller;
		return controller;
	};

	const addFile = async () => {
		const controller = begin();
		try {
			const picked = await pickFileFromPicker();
			setState({ kind: "preparing", pct: null });
			const outcome = await addFileToPageBook(book, picked, {
				signal: controller.signal,
				onProgress: (pct) => setState({ kind: "preparing", pct }),
			});
			if (controller.signal.aborted) return;
			// Attached: the reader gains the file and draws the pages in place of this.
			setState(
				outcome === "attached" ? { kind: "preparing", pct: null } : { kind: "refused", outcome },
			);
		} catch (err) {
			if (controller.signal.aborted) return;
			const code = err instanceof Error ? err.message : "";
			if (code === "CANCELLED")
				setState((s) => (s.kind === "preparing" ? { kind: "not-here" } : s));
			else
				setState({
					kind: "failed",
					// The import's advice after "Nothing was saved" is for the library, not a file picked here.
					message: `${(ERROR_TOASTS[code]?.msg ?? "Couldn't add this file").replace(/(Nothing was saved)\b.*$/, "$1")}.`,
				});
		}
	};

	const download = async (total: number) => {
		const controller = begin();
		setState({ kind: "downloading", received: 0, total });
		try {
			const outcome = await downloadOriginalFile(book, {
				signal: controller.signal,
				onBytes: (received, bytes) => {
					if (!controller.signal.aborted) setState({ kind: "downloading", received, total: bytes });
				},
			});
			if (controller.signal.aborted) return;
			// Attached: the reader draws the pages at the kept place in place of this.
			if (outcome !== "attached") setState({ kind: "refused", outcome });
		} catch (err) {
			if (controller.signal.aborted) return;
			if (err instanceof DownloadStop) setState({ kind: "download-failed", failure: err.failure });
			else if (err instanceof Error && err.message === "CANCELLED") setState({ kind: "not-here" });
			else setState({ kind: "download-failed", failure: { kind: "failed" } });
		}
	};

	const cancel = () => {
		focus.arm();
		abort.current?.abort();
		setState({ kind: "not-here" });
	};

	const error =
		state.kind === "refused"
			? REFUSED[state.outcome]
			: state.kind === "failed"
				? state.message
				: state.kind === "download-failed" && (isOnline || state.failure.kind !== "offline")
					? downloadMessage(state.failure, book.isCopy)
					: null;
	const canRetryDownload = state.kind !== "download-failed" || state.failure.kind !== "not-synced";
	// Access to the owner's storage is what the copy is missing; a download or a file of her own is the fallback.
	const isAccessFirst = copyPlace === "needs-access";
	const showsDownload = downloadBytes !== null && canRetryDownload;

	return (
		<div className="flex max-w-sm flex-col items-center gap-3" data-testid="pages-unavailable">
			{copyPlace ? (
				<CopyAccessNotice
					book={book}
					access={copyPlace}
					className="items-center text-center"
					isAccessFirst={isAccessFirst}
				/>
			) : (
				<p className="m-0 font-medium text-foreground">
					{notConnected ? "In your storage, not connected here" : "This file isn't on this device"}
				</p>
			)}
			<p className="m-0 text-sm" data-testid="page-placeholder-label">
				Your place, {label.charAt(0).toLowerCase()}
				{label.slice(1)}, is kept.
			</p>
			{notConnected && (
				<p className="m-0 text-sm" data-testid="pages-not-connected">
					{notConnected.label
						? `Set up ${notConnected.label} on this device to read it from your storage.`
						: "Set up its storage connection on this device to read it from there."}{" "}
					<Link to="/tabs/settings/storage" className="touch-hit text-primary underline">
						Your storage
					</Link>
				</p>
			)}
			{/* Sized to the tallest state so the heading above stays put while the state changes. */}
			<div
				ref={focus.box}
				className="flex min-h-24 w-full flex-col items-center justify-start gap-3"
				data-testid="pages-unavailable-state"
			>
				{error && (
					<p
						role="alert"
						className="m-0 font-medium text-sm text-warning"
						data-testid="pages-unavailable-error"
					>
						{error}
					</p>
				)}
				{isElsewhere && state.kind === "not-here" && (
					<p className="m-0 text-sm" data-testid="pages-elsewhere">
						If another of your devices has it, move it to Lesefluss cloud there, or add the file
						here.
					</p>
				)}
				{!canKeepOriginals() ? (
					<p className="m-0 text-sm">{ERROR_TOASTS.PAGE_FILES_UNSUPPORTED.msg}.</p>
				) : state.kind === "downloading" ? (
					<div className="flex w-full max-w-60 flex-col items-center gap-2">
						<p className="m-0 text-sm" role="status">
							{downloadStatus(state)}
						</p>
						<Progress
							value={(state.received / Math.max(1, state.total)) * 100}
							aria-label="Download progress"
							aria-valuetext={downloadStatus(state)}
						/>
						<Button variant="secondary" size="sm" onClick={cancel}>
							Cancel
						</Button>
					</div>
				) : state.kind === "preparing" ? (
					<div className="flex items-center gap-3">
						<p className="m-0 flex items-center gap-2 text-sm" role="status">
							<Loader2 className="size-4 animate-spin" />
							{state.pct === null ? "Adding the file…" : `Adding the file… ${state.pct}%`}
						</p>
						{/* Only a copy can stop: a small file is read and hashed in one go. */}
						{state.pct !== null && (
							<Button variant="secondary" size="sm" onClick={cancel}>
								Cancel
							</Button>
						)}
					</div>
				) : listPending ? null : (
					// Held back while the lists load, so Add the file does not change its look when a Download joins it.
					<div
						className={
							isAccessFirst
								? cn("flex flex-col gap-2", PLACEHOLDER_ACTION_WIDTH)
								: "flex w-full flex-col gap-2 md:w-auto md:flex-row md:justify-center"
						}
					>
						{downloadBytes !== null && canRetryDownload && (
							<Button
								variant={isAccessFirst ? "secondary" : "default"}
								disabled={!isOnline}
								onClick={() => void download(downloadBytes)}
							>
								{!isOnline
									? "Connect to download"
									: state.kind === "download-failed"
										? "Try again"
										: downloadBytes === 0
											? "Download"
											: `Download · ${formatBytes(downloadBytes)}`}
							</Button>
						)}
						<Button
							variant={isAccessFirst || showsDownload ? "secondary" : "default"}
							onClick={() => void addFile()}
						>
							{state.kind === "refused" || state.kind === "failed"
								? "Choose another file"
								: "Add the file"}
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}
