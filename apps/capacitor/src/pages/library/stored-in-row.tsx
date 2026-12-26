import { isSyncEligible } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useState } from "react";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import type { Connection } from "@/services/connectors/connections";
import { hasOwnFile, type StoredPlace, storedPlaceOf } from "@/services/connectors/file-location";
import { hasFilePlace } from "@/services/connectors/streamed-book";
import { STORING_TEST_FIRST, writeAccess } from "@/services/connectors/write-access";
import { syncKeys } from "@/services/db/hooks/query-keys";
import { useCloudStorage } from "@/services/db/hooks/use-cloud-storage";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import { useServerMovesPlaces } from "@/services/db/hooks/use-server-moves-places";
import type { Book } from "@/services/db/schema";
import { useBookReaders } from "@/services/files/book-readers";
import {
	cancelMove,
	dismissMoveFailure,
	type Move,
	type MoveFailure,
	type MoveView,
	type NewBookPlace,
	startMove,
	useMoveView,
} from "@/services/files/moves";
import { dismissOldFileNotice, useKeptOldFile } from "@/services/files/old-file-notices";
import { canKeepOriginals } from "@/services/originals";
import { isPageBook } from "@/services/page-books";
import { useBuddyReads } from "@/services/social/buddy-reads";
import { retryOriginalUpload } from "@/services/sync/original-upload";
import { SYNC_ENABLED } from "@/services/sync/session";
import { formatBytePair, formatBytes } from "@/utils/format-bytes";
import { formatPercent } from "@/utils/format-percent";
import { downloadMessage } from "../reader/pages-unavailable";
import type { FileSyncState } from "./file-sync-state";
import { importErrorReason } from "./import-errors";
import { type MoveChoiceOptions, MoveSheet, type OldPlace } from "./move-sheet";
import { type FileReader, type MoveTarget, moveTargets, readersOf } from "./move-targets";
import { useFileSyncState } from "./use-file-sync-state";

const MOVE_REFUSED = {
	different:
		"The file in your storage isn't this book's file any more. The copy in Lesefluss cloud stays.",
	gone: "This book is no longer in your library.",
	storedElsewhere:
		"The file reached Lesefluss cloud meanwhile. Move it on a device where this connection is set up.",
} as const;

const STORE_FAILED: Record<string, string> = {
	MOVE_MISMATCH: "The stored file didn't match this book and may stay in the folder.",
	MOVE_CHECK_FAILED: "The stored file couldn't be read back to check it.",
	MOVE_REFUSED: "Your storage refused the file.",
	MOVE_NO_FREE_NAME: "Too many other files in that folder have this book's name.",
	MOVE_NO_FILE: "The file isn't on this device.",
	MOVE_GONE: "This book is no longer in your library.",
	MOVE_FETCHED_DIFFERENT: "The file in your storage isn't this book's file any more.",
};

function storeFailedReason(code: string): string {
	return (
		STORE_FAILED[code] ??
		(code.startsWith("SOURCE_") || code === "MOVE_WRITE_FAILED"
			? "Your storage couldn't be reached or didn't take the file."
			: "The move stopped.")
	);
}

/** Every failure of a move leaves the book where it was. */
function storeFailedMessage(code: string): string {
	return `${storeFailedReason(code)} The book still opens from where it was; nothing was removed there.`;
}

const NEW_BOOK_MOVE_STOPPED: Record<string, string> = {
	OFFLINE: "You were offline.",
	SIGNED_OUT: "You're signed out.",
	NOT_YET: "Your sync server can't store books in your own storage yet.",
	FILE_NOT_SYNCABLE: "This file can't be kept in Lesefluss cloud.",
	INTERRUPTED: "The app closed before it finished.",
};

/** The move to the default place after import stopped: the book never left this device. */
function newBookMoveMessage(code: string, placeLabel: string): string {
	const reason = NEW_BOOK_MOVE_STOPPED[code] ?? storeFailedReason(code);
	return `Couldn't store it in ${placeLabel}: ${reason} It stays on this device.`;
}

const OLD_FILE_KEPT = {
	refused: "your key may not remove files there",
	failed: "it couldn't be removed",
} as const;

function moveFailedMessage(code: string): string {
	if (code === "SOURCE_NO_RANGES")
		return "Your storage can't send this file in parts, so it can't be checked. The copy in Lesefluss cloud stays.";
	return `${importErrorReason(code) ?? "The file in your storage couldn't be read"}. The copy in Lesefluss cloud stays.`;
}

/** What the row says about a manual move that stopped. */
function failedMoveMessage(move: Move, { code, download }: MoveFailure): string {
	switch (move.kind) {
		case "to-cloud":
			return "Could not start the move. Try again.";
		case "to-device":
			return "Could not leave Lesefluss cloud. The copy there stays. Try again.";
		case "to-place":
			if (code === "CLOUD_CHECK_FAILED") return "Could not check Lesefluss cloud. Try again.";
			if (code === "stored-elsewhere") return MOVE_REFUSED.storedElsewhere;
			if (code === "different" || code === "gone") return MOVE_REFUSED[code];
			return moveFailedMessage(code);
		case "download-original":
			if (download) return downloadMessage(download, false);
			if (code === "gone") return MOVE_REFUSED.gone;
			if (code === "different") return downloadMessage({ kind: "mismatch" }, false);
			return move.fromStorage
				? moveFailedMessage(code)
				: downloadMessage({ kind: "failed" }, false);
		default:
			return storeFailedMessage(code);
	}
}

const UPLOADING: ReadonlySet<FileSyncState["kind"]> = new Set(["preparing", "uploading", "paused"]);

/**
 * "Stored in" in the file card: where the book's own file is kept for the
 * account, with Move. Lesefluss cloud's copy is freed only once the file has
 * another place to stay.
 */
export function StoredInRow({ book, isLoggedIn }: { book: Book; isLoggedIn: boolean }) {
	const connections = connectorHooks.useConnections().data;
	if (!hasOwnFile(book)) return null;
	return <StoredInBody book={book} isLoggedIn={isLoggedIn} connections={connections} />;
}

function StoredInBody({
	book,
	isLoggedIn,
	connections,
}: {
	book: Book;
	isLoggedIn: boolean;
	connections: readonly Connection[] | undefined;
}) {
	const queryClient = useQueryClient();
	const asksServer = isLoggedIn && !!book.sourceSha256;
	const sync = useFileSyncState(book, isLoggedIn, asksServer);
	const { state, isOnline, isStored } = sync;
	const [isSheetOpen, setIsSheetOpen] = useState(false);
	const view = useMoveView(book.id);
	const focus = useKeepFocus<HTMLDivElement>(`${view?.phase ?? "idle"}:${state.kind}`);

	const isTextBook = !isPageBook(book);
	const { data: cloudStorage } = useCloudStorage(isLoggedIn && SYNC_ENABLED);
	const textSyncs =
		isTextBook &&
		isLoggedIn &&
		isSyncEligible(book) &&
		!cloudStorage?.notBackedUp.some((b) => b.id === book.id);
	const placeConnectionId = hasFilePlace(book) ? (book.sourceConnectorId ?? null) : null;
	const placeConnection = connections?.find((c) => c.id === placeConnectionId);
	const current = storedPlaceOf({
		book,
		isInCloud: state.kind === "synced" || isStored,
		placeConnectionId,
	});
	// Until the server's list answers, a copy in Lesefluss cloud can't be told from none.
	const isPlaceKnown = !asksServer || sync.isListed || current.kind === "cloud";
	const canDownloadOriginal =
		current.kind === "cloud" || (current.kind === "storage" && !!placeConnection?.connectedHere);
	const isUploading = UPLOADING.has(state.kind);
	const connectionLabel = (connectionId: string) =>
		connections?.find((c) => c.id === connectionId)?.label ?? "your storage";
	const failed = view?.phase === "failed" ? view : null;
	// A failure after import counts only while the book is still where it was imported.
	const newBookFailure =
		failed?.move.kind === "new-book" && current.kind === "device" ? failed : null;
	const moveFailure = failed && failed.move.kind !== "new-book" ? failed : null;
	const moving = view && view.phase !== "failed" ? view : null;
	const isMoving = isUploading || moving !== null;
	const serverMovesPlaces = useServerMovesPlaces();
	const movesPlaces = isLoggedIn && serverMovesPlaces;
	// A text book's copies carry their own text: no friend loses it with the file.
	const readers = useBookReaders(book.id, isSheetOpen && movesPlaces && !isTextBook);
	// A cached answer may predate a friend's new copy: only this opening's counts.
	const freshReaders = readers.isFetching || readers.isError ? null : (readers.data ?? null);
	const reads = useBuddyReads(
		isLoggedIn && isSheetOpen && !movesPlaces && !isTextBook && current.kind === "cloud",
	);
	const keptOldFile = useKeptOldFile(book.id);
	// biome-ignore lint/style/noNonNullAssertion: own page books carry it, and hasOwnFile admits no text book without it.
	const sha256 = book.sourceSha256!;

	const moveOf = (
		target: MoveTarget,
		{ removeOld, folder, removeDeviceCopy }: MoveChoiceOptions,
	): Move | null => {
		switch (target.move) {
			case "upload":
				return { kind: "to-cloud", removeDeviceCopy };
			case "stop-syncing":
				return { kind: "to-device" };
			case "to-place":
				return {
					kind: "to-place",
					isStored,
					isConnectedHere: !!placeConnection?.connectedHere,
				};
			case "to-connection":
				return {
					kind: "to-connection",
					connectionId: target.id.slice("connection:".length),
					fromStorage: current.kind === "storage",
					removeOld,
					...(folder !== undefined && { folder }),
					keepDeviceCopy: !removeDeviceCopy,
				};
			case "leave-to-device":
				return { kind: "leave", to: "device", removeOld };
			case "leave-to-cloud":
				return { kind: "leave", to: "cloud", removeOld, removeDeviceCopy };
			default:
				return null;
		}
	};

	const start = (move: Move) => {
		focus.arm();
		void startMove(book, move);
	};

	const runMove = (target: MoveTarget, options: MoveChoiceOptions) => {
		setIsSheetOpen(false);
		const move = moveOf(target, options);
		if (move) start(move);
	};

	const cancel = () => {
		focus.arm();
		cancelMove(book.id, sha256);
	};

	const movingTitle = (): string => {
		if (moving?.phase === "stopping") return "Stopping the move";
		return moving ? titleOf(moving.move) : "Moving to Lesefluss cloud";
	};

	const titleOf = (move: Move): string => {
		switch (move.kind) {
			case "to-cloud":
				return "Moving to Lesefluss cloud";
			case "to-device":
				return "Moving to This device";
			case "leave":
				return move.to === "device" ? "Moving to This device" : "Moving to Lesefluss cloud";
			case "to-place":
				return `Moving to ${placeConnection?.label ?? "Your storage"}`;
			case "download-original":
				return "Downloading the original";
			case "to-connection":
				return `Moving to ${connectionLabel(move.connectionId)}`;
			case "new-book":
				return `Moving to ${placeLabel(move.place, connectionLabel)}`;
		}
	};

	const targets = isSheetOpen
		? moveTargets({
				current,
				isSignedIn: isLoggedIn,
				isOnline,
				hasFileHere: sync.hasFileHere,
				isTextBook,
				textSyncs,
				canFetchHere: !!placeConnection?.connectedHere && canKeepOriginals(),
				canKeepFiles: canKeepOriginals(),
				isUnreadable: state.kind === "unreadable",
				fileBytes:
					"bytes" in state && typeof state.bytes === "number" ? state.bytes : sync.storedBytes,
				cloudSpace: sync.space,
				refusal: state.kind === "refused" ? state.refusal : null,
				placeConnectionId,
				connections: (connections ?? []).map((c) => ({
					...c,
					access: writeAccess.of(c.id),
				})),
				serverMovesPlaces: movesPlaces,
				readers: isTextBook
					? []
					: movesPlaces
						? (freshReaders?.map((r) => ({ ...r, readsCloud: r.readsCloud ?? false })) ?? null)
						: current.kind !== "cloud"
							? []
							: reads.data
								? readersOf(reads.data, book).map((name): FileReader => ({ name, reaches: [] }))
								: null,
				readersFailed: !isTextBook && (movesPlaces ? readers.isError : reads.isError),
			})
		: [];

	const label = placeConnection?.label ?? "Your storage";
	const progress = progressOf(state, moving);
	const oldPlace: OldPlace | null =
		current.kind === "storage" && placeConnectionId
			? oldPlaceOf(label, !!placeConnection?.connectedHere, writeAccess.of(placeConnectionId))
			: null;
	return (
		<div
			ref={focus.box}
			data-testid="stored-in"
			className="flex flex-col gap-2 border-border border-t pt-3"
		>
			<div className="flex items-center justify-between gap-3">
				<div className="min-w-0">
					<p className={`${LIST_ROW_LABEL} m-0 truncate font-medium`}>
						{isMoving ? movingTitle() : isTextBook ? "Original file" : "Stored in"}
					</p>
					<p
						className={`${LIST_ROW_SUB} m-0 ${isMoving ? "truncate" : "break-words"}`}
						role={isMoving ? "status" : undefined}
					>
						{isMoving
							? movingText(state, moving)
							: placeText({
									current,
									isPlaceKnown,
									label,
									placeConnection,
									areConnectionsLoaded: connections !== undefined,
									path: book.sourcePath,
									storedBytes: sync.storedBytes,
									quotaBytes: sync.space?.quotaBytes ?? null,
									noList: state.kind === "no-list",
									textSyncs,
								})}
					</p>
				</div>
				{isMoving ? (
					<Button
						variant="outline"
						size="sm"
						disabled={moving?.phase === "busy" || moving?.phase === "stopping"}
						onClick={cancel}
						className="shrink-0"
					>
						Cancel
					</Button>
				) : !isLoggedIn && SYNC_ENABLED ? (
					// Signed out, only this device can hold the file: there is nowhere to move it (D9).
					<Button asChild variant="outline" size="sm" className="shrink-0">
						<Link to="/tabs/settings/sync">Sign in to move</Link>
					</Button>
				) : (
					<Button
						variant="outline"
						size="sm"
						disabled={!isPlaceKnown || state.kind === "failed" || current.kind === "elsewhere"}
						onClick={() => {
							if (moveFailure) dismissMoveFailure(book.id);
							// A refusal means the cached space was stale; the sheet judges from the live one.
							if (state.kind === "refused")
								void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
							setIsSheetOpen(true);
						}}
						className="shrink-0"
					>
						Move
					</Button>
				)}
			</div>
			{/* Always laid out, so the row keeps its height when a move starts and ends. */}
			<Progress
				value={progress ?? 0}
				aria-hidden={progress === null}
				aria-label="Move progress"
				className={progress === null ? "invisible h-1" : "h-1"}
				indicatorClassName={state.kind === "paused" ? "bg-muted-foreground/40" : undefined}
			/>
			{/* Laid out whenever it could apply, so the row keeps its height while the list loads and the download runs. */}
			{isTextBook && !book.filePath && canKeepOriginals() && (
				<Button
					variant="outline"
					size="sm"
					className="self-start"
					disabled={!canDownloadOriginal || isMoving || !isOnline}
					onClick={() =>
						start({ kind: "download-original", fromStorage: current.kind === "storage" })
					}
				>
					Download original
				</Button>
			)}
			<RowNotice
				state={state}
				moveFailed={
					moveFailure
						? {
								message: failedMoveMessage(moveFailure.move, moveFailure.failure),
								onRetry:
									moveFailure.move.kind === "to-connection"
										? () => start(moveFailure.move)
										: undefined,
							}
						: null
				}
				isOnline={isOnline}
				isRetrying={sync.syncedFiles.isFetching}
				onRetryList={() => void sync.syncedFiles.refetch()}
				onRetryUpload={() => {
					focus.arm();
					void retryOriginalUpload(book.id);
				}}
				onCancelUpload={cancel}
				newBookMoveFailed={
					newBookFailure
						? newBookMoveMessage(
								newBookFailure.failure.code,
								newBookFailure.move.kind === "new-book"
									? placeLabel(newBookFailure.move.place, connectionLabel)
									: "",
							)
						: null
				}
				canRetryNewBookMove={newBookFailure?.failure.code !== "FILE_NOT_SYNCABLE"}
				onDismissNewBookMove={() => dismissMoveFailure(book.id)}
				onRetryNewBookMove={() => {
					if (newBookFailure) start(newBookFailure.move);
				}}
			/>
			{keptOldFile && (
				<div className="flex items-start justify-between gap-3">
					<p className="m-0 break-words text-muted-foreground text-sm">
						The old file stays in{" "}
						{connections?.find((c) => c.id === keptOldFile.connectionId)?.label ?? "your storage"}{" "}
						at {keptOldFile.key}: {OLD_FILE_KEPT[keptOldFile.reason]}.
					</p>
					<Button
						variant="outline"
						size="sm"
						className="shrink-0"
						onClick={() => dismissOldFileNotice(book.id)}
					>
						Dismiss
					</Button>
				</div>
			)}
			<MoveSheet
				isOpen={isSheetOpen}
				onClose={() => setIsSheetOpen(false)}
				title={book.title}
				targets={targets}
				oldPlace={oldPlace}
				hasFileHere={sync.hasFileHere}
				onMove={runMove}
			/>
		</div>
	);
}

function oldPlaceOf(
	label: string,
	isConnectedHere: boolean,
	access: ReturnType<typeof writeAccess.of>,
): OldPlace {
	if (!isConnectedHere)
		return {
			label,
			canRemove: false,
			why: "It isn't set up on this device, so the old file stays there.",
		};
	if (access !== "store-and-remove")
		return {
			label,
			canRemove: false,
			why:
				access === "untested"
					? `${STORING_TEST_FIRST} Until then the old file stays there.`
					: "Its key can't remove files, so the old file stays there.",
		};
	return { label, canRemove: true, why: "" };
}

function placeLabel(place: NewBookPlace, connectionLabel: (id: string) => string): string {
	return place.kind === "cloud" ? "Lesefluss cloud" : connectionLabel(place.connectionId);
}

function progressOf(state: FileSyncState, move: MoveView | null): number | null {
	if (move?.phase === "fetching" || move?.phase === "checking")
		return (move.done / Math.max(1, move.total)) * 100;
	// Writing is the first half, reading it back to check it the second.
	if (move?.phase === "storing")
		return (
			(move.progress.done / Math.max(1, move.progress.total)) * 50 +
			(move.progress.step === "checking" ? 50 : 0)
		);
	if (state.kind === "uploading" || state.kind === "paused")
		return (state.sentBytes / Math.max(1, state.bytes)) * 100;
	if (state.kind === "preparing") return 0;
	return null;
}

function movingText(state: FileSyncState, move: MoveView | null): string {
	if (move?.phase === "fetching")
		return move.total > 0
			? `Downloading the file here, ${formatBytePair(move.done, move.total)}`
			: "Downloading the file here…";
	if (move?.phase === "storing") {
		const { step, done, total } = move.progress;
		const amount = total > 0 ? `, ${formatBytePair(done, total)}` : "…";
		return step === "writing" ? `Storing the file${amount}` : `Checking the file${amount}`;
	}
	if (move?.phase === "checking")
		return move.total > 0
			? `Checking the file, ${formatBytePair(move.done, move.total)}`
			: "Checking the file…";
	switch (state.kind) {
		case "preparing":
			return `Preparing ${formatPercent(state.share * 100)}`;
		case "uploading":
			return formatBytePair(state.sentBytes, state.bytes);
		case "paused":
			return state.offline ? "Paused, no connection" : "Paused, continues in a moment";
		default:
			return "Moving…";
	}
}

function placeText({
	current,
	isPlaceKnown,
	label,
	placeConnection,
	areConnectionsLoaded,
	path,
	storedBytes,
	quotaBytes,
	noList,
	textSyncs,
}: {
	current: StoredPlace;
	isPlaceKnown: boolean;
	label: string;
	placeConnection: Connection | undefined;
	areConnectionsLoaded: boolean;
	path: string | null;
	storedBytes: number | null;
	quotaBytes: number | null;
	noList: boolean;
	/** A text book's text syncs on its own: only its original file has a place. */
	textSyncs: boolean;
}): React.ReactNode {
	if (!isPlaceKnown)
		return noList ? "Lesefluss cloud can't be checked right now." : "Checking Lesefluss cloud…";
	switch (current.kind) {
		case "device":
			return textSyncs
				? "This device. The book itself syncs to your other devices."
				: "This device only";
		case "cloud":
			return storedBytes !== null && quotaBytes !== null
				? `Lesefluss cloud · ${formatBytes(storedBytes)} of your ${formatBytes(quotaBytes)}`
				: "Lesefluss cloud";
		case "storage":
			if (areConnectionsLoaded && !placeConnection?.connectedHere)
				return (
					<>
						{label}, not set up on this device.{" "}
						<Link to="/tabs/settings/storage" className="touch-hit text-primary underline">
							Set it up
						</Link>
					</>
				);
			return path ? `${label} · ${path}` : label;
		case "elsewhere":
			return "Another of your devices. Move it from there.";
	}
}

function RowNotice({
	state,
	moveFailed,
	isOnline,
	isRetrying,
	onRetryList,
	onRetryUpload,
	onCancelUpload,
	newBookMoveFailed,
	canRetryNewBookMove,
	onDismissNewBookMove,
	onRetryNewBookMove,
}: {
	state: FileSyncState;
	moveFailed: { message: string; onRetry?: () => void } | null;
	newBookMoveFailed: string | null;
	canRetryNewBookMove: boolean;
	onDismissNewBookMove: () => void;
	onRetryNewBookMove: () => void;
	isOnline: boolean;
	isRetrying: boolean;
	onRetryList: () => void;
	onRetryUpload: () => void;
	onCancelUpload: () => void;
}) {
	if (moveFailed) {
		const { onRetry } = moveFailed;
		return (
			<div className="flex flex-col gap-2">
				<p role="alert" className="m-0 text-destructive text-sm">
					{moveFailed.message}
				</p>
				{onRetry && (
					<Button variant="outline" size="sm" className="self-start" onClick={onRetry}>
						Try again
					</Button>
				)}
			</div>
		);
	}
	if (state.kind === "failed")
		return (
			<div className="flex flex-col gap-2">
				<p role="alert" className="m-0 text-destructive text-sm">
					Move to Lesefluss cloud stopped: {state.reason} Nothing was removed.
				</p>
				<div className="flex gap-2">
					<Button variant="outline" size="sm" onClick={onRetryUpload}>
						Try again
					</Button>
					<Button variant="outline" size="sm" onClick={onCancelUpload}>
						Cancel
					</Button>
				</div>
			</div>
		);
	if (state.kind === "refused")
		return (
			<p className="m-0 text-destructive text-sm">
				Not enough space in Lesefluss cloud: needs {formatBytes(state.refusal.needed)},{" "}
				{formatBytes(state.refusal.free)} free of {formatBytes(state.refusal.quota)}.{" "}
				<Link to="/tabs/settings/sync" className="touch-hit text-primary underline">
					See what uses it
				</Link>
			</p>
		);
	if (newBookMoveFailed)
		return (
			<div className="flex flex-col gap-2">
				<p className="m-0 text-destructive text-sm">{newBookMoveFailed}</p>
				<div className="flex gap-2">
					{canRetryNewBookMove && (
						<Button variant="outline" size="sm" onClick={onRetryNewBookMove}>
							Try again
						</Button>
					)}
					<Button variant="outline" size="sm" onClick={onDismissNewBookMove}>
						Dismiss
					</Button>
				</div>
			</div>
		);
	if (state.kind === "no-list" && isOnline)
		return (
			<Button
				variant="outline"
				size="sm"
				className="self-start"
				disabled={isRetrying}
				onClick={onRetryList}
			>
				Try again
			</Button>
		);
	return null;
}
