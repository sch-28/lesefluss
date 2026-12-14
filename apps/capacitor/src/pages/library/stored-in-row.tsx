import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import type { Connection } from "@/services/connectors/connections";
import {
	hasOwnFile,
	moveToYourStorage,
	type StoredPlace,
	stopBeforeStored,
	storedPlaceOf,
} from "@/services/connectors/file-location";
import { hasFilePlace, keepBookOffline } from "@/services/connectors/streamed-book";
import { writeAccess } from "@/services/connectors/write-access";
import { bookKeys, syncKeys } from "@/services/db/hooks/query-keys";
import { useStopSyncingFile } from "@/services/db/hooks/use-cloud-storage";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import { useServerMovesPlaces } from "@/services/db/hooks/use-server-moves-places";
import type { Book } from "@/services/db/schema";
import { useBookReaders } from "@/services/files/book-readers";
import {
	cancelNewBookMove,
	dismissNewBookMove,
	moveNewBook,
	type NewBookMoveFailure,
	useNewBookMoveView,
} from "@/services/files/default-place";
import { type MoveProgress, moveToConnection } from "@/services/files/move";
import {
	dropPendingLeave,
	type MoveOutOptions,
	moveBetweenConnections,
	moveOutToCloud,
	moveOutToDevice,
} from "@/services/files/move-out";
import { dismissOldFileNotice, useKeptOldFile } from "@/services/files/old-file-notices";
import { canKeepOriginals } from "@/services/originals";
import { isPageBook } from "@/services/page-books";
import { useBuddyReads } from "@/services/social/buddy-reads";
import { DownloadStop, downloadOriginalFile } from "@/services/sync/original-download";
import {
	forgetOriginalUpload,
	retryOriginalUpload,
	startOriginalUpload,
} from "@/services/sync/original-upload";
import { formatBytePair, formatBytes } from "@/utils/format-bytes";
import { formatPercent } from "@/utils/format-percent";
import { downloadMessage } from "../reader/pages-unavailable";
import type { FileSyncState } from "./file-sync-state";
import { importErrorReason } from "./import-errors";
import { type MoveChoiceOptions, MoveSheet, type OldPlace } from "./move-sheet";
import { type FileReader, type MoveTarget, moveTargets, readersOf } from "./move-targets";
import { useFileSyncState } from "./use-file-sync-state";

type MoveState =
	| { kind: "idle" }
	| { kind: "busy"; title: string }
	| { kind: "checking"; read: number; total: number }
	| { kind: "fetching"; title: string; received: number; total: number }
	| { kind: "storing"; label: string; progress: MoveProgress }
	| { kind: "failed"; message: string; retry?: MoveTarget; retryOptions?: MoveChoiceOptions };

const MOVE_REFUSED = {
	different:
		"The file in your storage isn't this book's file any more. The copy in Lesefluss cloud stays.",
	gone: "This book is no longer in your library.",
	storedElsewhere:
		"The file reached Lesefluss cloud meanwhile. Move it on a device where this connection is set up.",
} as const;

const STORE_FAILED: Record<string, string> = {
	MOVE_MISMATCH: "The stored file didn't match this book, so it was removed again.",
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
function newBookMoveMessage(failure: NewBookMoveFailure, placeLabel: string): string {
	const reason = NEW_BOOK_MOVE_STOPPED[failure.code] ?? storeFailedReason(failure.code);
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
	const stop = useStopSyncingFile();
	const [move, setMove] = useState<MoveState>({ kind: "idle" });
	const [isSheetOpen, setIsSheetOpen] = useState(false);
	const abort = useRef<AbortController | null>(null);
	useEffect(() => () => abort.current?.abort(), []);
	const focus = useKeepFocus<HTMLDivElement>(`${move.kind}:${state.kind}`);

	const isTextBook = !isPageBook(book);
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
	const newBookMove = useNewBookMoveView(book.id);
	const connectionLabel = (connectionId: string) =>
		connections?.find((c) => c.id === connectionId)?.label ?? "your storage";
	// A failure counts only while the book is still where it was imported.
	const newBookFailure =
		newBookMove?.kind === "failed" && current.kind === "device" ? newBookMove.failure : null;
	const newBookStoring = newBookMove?.kind === "storing" ? newBookMove : null;
	// The move to the default place after import runs outside this row; it shows as one of the row's own.
	const shownMove: MoveState = newBookStoring
		? {
				kind: "storing",
				label: connectionLabel(newBookStoring.connectionId),
				progress: newBookStoring.progress,
			}
		: move;
	const isMoving =
		isUploading ||
		shownMove.kind === "checking" ||
		shownMove.kind === "busy" ||
		shownMove.kind === "storing" ||
		shownMove.kind === "fetching";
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

	const fail = (message: string, retry?: MoveTarget, retryOptions?: MoveChoiceOptions) =>
		setMove({ kind: "failed", message, retry, retryOptions });
	const refreshCloud = () => {
		void queryClient.invalidateQueries({ queryKey: syncKeys.syncedFiles });
		void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
	};

	const toCloud = async () => {
		setMove({ kind: "busy", title: "Moving to Lesefluss cloud" });
		try {
			await startOriginalUpload(book);
			setMove({ kind: "idle" });
		} catch {
			fail("Could not start the move. Try again.");
		}
	};

	const toDevice = async () => {
		setMove({ kind: "busy", title: "Moving to This device" });
		try {
			await forgetOriginalUpload(book.id);
			await stop.mutateAsync(sha256);
			setMove({ kind: "idle" });
		} catch {
			fail("Could not leave Lesefluss cloud. The copy there stays. Try again.");
		} finally {
			void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
		}
	};

	const toPlace = async () => {
		if (!isStored) {
			setMove({ kind: "busy", title: `Moving to ${placeConnection?.label ?? "Your storage"}` });
			try {
				if ((await stopBeforeStored(book.id, sha256)) === "stopped") {
					setMove({ kind: "idle" });
					return;
				}
			} catch {
				fail("Could not check Lesefluss cloud. Try again.");
				return;
			} finally {
				refreshCloud();
			}
			if (!placeConnection?.connectedHere) {
				fail(MOVE_REFUSED.storedElsewhere);
				return;
			}
		}
		const controller = new AbortController();
		abort.current = controller;
		setMove({ kind: "checking", read: 0, total: 0 });
		try {
			const outcome = await moveToYourStorage(book.id, {
				signal: controller.signal,
				onBytes: (read, total) => {
					if (!controller.signal.aborted) setMove({ kind: "checking", read, total });
				},
			});
			if (controller.signal.aborted) return;
			await queryClient.invalidateQueries({ queryKey: syncKeys.syncedFiles });
			void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
			if (outcome === "moved") setMove({ kind: "idle" });
			else fail(MOVE_REFUSED[outcome]);
		} catch (err) {
			if (controller.signal.aborted) return;
			const code = err instanceof Error ? err.message : "";
			if (code === "CANCELLED") setMove({ kind: "idle" });
			else fail(moveFailedMessage(code));
		}
	};

	const downloadOriginal = async () => {
		focus.arm();
		const title = "Downloading the original";
		const controller = new AbortController();
		abort.current = controller;
		setMove({ kind: "fetching", title, received: 0, total: 0 });
		const onBytes = (received: number, total: number) => {
			if (!controller.signal.aborted) setMove({ kind: "fetching", title, received, total });
		};
		try {
			const outcome =
				current.kind === "storage"
					? await keepBookOffline(book, {
							signal: controller.signal,
							onProgress: ({ received, total }) => onBytes(received, total),
						})
					: await downloadOriginalFile(book, { signal: controller.signal, onBytes });
			if (controller.signal.aborted) return;
			if (outcome === "attached") setMove({ kind: "idle" });
			else
				fail(outcome === "gone" ? MOVE_REFUSED.gone : downloadMessage({ kind: "mismatch" }, false));
		} catch (err) {
			if (controller.signal.aborted) return;
			const code = err instanceof Error ? err.message : "";
			if (err instanceof DownloadStop) fail(downloadMessage(err.failure, false));
			else if (code === "CANCELLED") setMove({ kind: "idle" });
			else if (current.kind === "storage") fail(moveFailedMessage(code));
			else fail(downloadMessage({ kind: "failed" }, false));
		}
	};

	const fetchOptions = (
		controller: AbortController,
		title: string,
		removeOld: boolean,
	): MoveOutOptions => ({
		removeOld,
		signal: controller.signal,
		onProgress: ({ received, total }) => {
			if (!controller.signal.aborted) setMove({ kind: "fetching", title, received, total });
		},
	});

	const leave = async (to: "device" | "cloud", { removeOld }: MoveChoiceOptions) => {
		const title = to === "device" ? "Moving to This device" : "Moving to Lesefluss cloud";
		const controller = new AbortController();
		abort.current = controller;
		setMove({ kind: "fetching", title, received: 0, total: 0 });
		try {
			const options = fetchOptions(controller, title, removeOld);
			if (to === "device") await moveOutToDevice(book.id, options);
			else await moveOutToCloud(book.id, options);
			void queryClient.invalidateQueries({ queryKey: bookKeys.all });
			if (controller.signal.aborted) return;
			setMove({ kind: "idle" });
		} catch (err) {
			if (controller.signal.aborted) return;
			const code = err instanceof Error ? err.message : "";
			if (code === "CANCELLED") setMove({ kind: "idle" });
			else fail(storeFailedMessage(code));
		} finally {
			refreshCloud();
		}
	};

	const toConnection = async (target: MoveTarget, { removeOld }: MoveChoiceOptions) => {
		const connectionId = target.id.slice("connection:".length);
		const label = target.title;
		const controller = new AbortController();
		abort.current = controller;
		const storing = (progress: MoveProgress) => {
			if (!controller.signal.aborted) setMove({ kind: "storing", label, progress });
		};
		try {
			if (current.kind === "storage") {
				setMove({ kind: "fetching", title: `Moving to ${label}`, received: 0, total: 0 });
				await moveBetweenConnections(
					book.id,
					connectionId,
					fetchOptions(controller, `Moving to ${label}`, removeOld),
					storing,
				);
			} else {
				storing({ step: "writing", done: 0, total: 0 });
				await moveToConnection(book.id, connectionId, {
					keepDeviceCopy: true,
					signal: controller.signal,
					onProgress: storing,
				});
			}
			// The re-point wrote the row behind React Query's back.
			void queryClient.invalidateQueries({ queryKey: bookKeys.all });
			if (controller.signal.aborted) return;
			setMove({ kind: "idle" });
		} catch (err) {
			if (controller.signal.aborted) return;
			const code = err instanceof Error ? err.message : "";
			if (code === "CANCELLED") setMove({ kind: "idle" });
			else fail(storeFailedMessage(code), target, { removeOld });
		} finally {
			refreshCloud();
		}
	};

	const runMove = (target: MoveTarget, options: MoveChoiceOptions) => {
		setIsSheetOpen(false);
		focus.arm();
		dismissOldFileNotice(book.id);
		dismissNewBookMove(book.id);
		if (target.move === "upload") void toCloud();
		else if (target.move === "stop-syncing") void toDevice();
		else if (target.move === "to-place") void toPlace();
		else if (target.move === "to-connection") void toConnection(target, options);
		else if (target.move === "leave-to-device") void leave("device", options);
		else if (target.move === "leave-to-cloud") void leave("cloud", options);
	};

	const cancel = () => {
		focus.arm();
		if (newBookStoring) {
			cancelNewBookMove(book.id);
			return;
		}
		if (move.kind === "checking" || move.kind === "storing" || move.kind === "fetching") {
			abort.current?.abort();
			setMove({ kind: "idle" });
			return;
		}
		setMove({ kind: "busy", title: "Stopping the move" });
		dropPendingLeave(book.id);
		// A copy that finished storing meanwhile stays; only an unfinished one is dropped.
		stopBeforeStored(book.id, sha256)
			.then(() => setMove({ kind: "idle" }))
			// The local upload is already forgotten; an unconfirmed reservation lapses on its own.
			.catch(() => setMove({ kind: "idle" }))
			.finally(refreshCloud);
	};

	const targets = isSheetOpen
		? moveTargets({
				current,
				isSignedIn: isLoggedIn,
				isOnline,
				hasFileHere: sync.hasFileHere,
				isTextBook,
				canFetchHere: !!placeConnection?.connectedHere && canKeepOriginals(),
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
	const progress = progressOf(state, shownMove);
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
						{isMoving ? movingTitle(shownMove, label) : "Stored in"}
					</p>
					<p
						className={`${LIST_ROW_SUB} m-0 ${isMoving ? "truncate" : "break-words"}`}
						role={isMoving ? "status" : undefined}
					>
						{isMoving
							? movingText(state, shownMove)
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
								})}
					</p>
				</div>
				{isMoving ? (
					<Button
						variant="outline"
						size="sm"
						disabled={move.kind === "busy"}
						onClick={cancel}
						className="shrink-0"
					>
						Cancel
					</Button>
				) : (
					<Button
						variant="outline"
						size="sm"
						disabled={!isPlaceKnown || state.kind === "failed" || current.kind === "elsewhere"}
						onClick={() => {
							setMove({ kind: "idle" });
							// A refusal means the cached space was stale; the sheet judges from the live one.
							if (state.kind === "refused") refreshCloud();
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
					onClick={() => void downloadOriginal()}
				>
					Download original
				</Button>
			)}
			<RowNotice
				state={state}
				move={move}
				isOnline={isOnline}
				isRetrying={sync.syncedFiles.isFetching}
				onRetryList={() => void sync.syncedFiles.refetch()}
				onRetryUpload={() => {
					focus.arm();
					void retryOriginalUpload(book.id);
				}}
				onCancelUpload={cancel}
				onRetryMove={(target, options) => {
					focus.arm();
					void toConnection(target, options);
				}}
				newBookMoveFailed={
					newBookFailure
						? newBookMoveMessage(
								newBookFailure,
								newBookFailure.place.kind === "cloud"
									? "Lesefluss cloud"
									: connectionLabel(newBookFailure.place.connectionId),
							)
						: null
				}
				canRetryNewBookMove={newBookFailure?.code !== "FILE_NOT_SYNCABLE"}
				onDismissNewBookMove={() => dismissNewBookMove(book.id)}
				onRetryNewBookMove={() => {
					if (!newBookFailure) return;
					focus.arm();
					void moveNewBook(book.id, newBookFailure.place);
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
					? "Run the storing test in Your storage first. Until then the old file stays there."
					: "Its key can't remove files, so the old file stays there.",
		};
	return { label, canRemove: true, why: "" };
}

function progressOf(state: FileSyncState, move: MoveState): number | null {
	if (move.kind === "fetching") return (move.received / Math.max(1, move.total)) * 100;
	if (move.kind === "checking") return (move.read / Math.max(1, move.total)) * 100;
	// Writing is the first half, reading it back to check it the second.
	if (move.kind === "storing")
		return (
			(move.progress.done / Math.max(1, move.progress.total)) * 50 +
			(move.progress.step === "checking" ? 50 : 0)
		);
	if (state.kind === "uploading" || state.kind === "paused")
		return (state.sentBytes / Math.max(1, state.bytes)) * 100;
	if (state.kind === "preparing") return 0;
	return null;
}

function movingTitle(move: MoveState, label: string): string {
	if (move.kind === "busy" || move.kind === "fetching") return move.title;
	if (move.kind === "storing") return `Moving to ${move.label}`;
	return move.kind === "checking" ? `Moving to ${label}` : "Moving to Lesefluss cloud";
}

function movingText(state: FileSyncState, move: MoveState): string {
	if (move.kind === "fetching")
		return move.total > 0
			? `Downloading the file here, ${formatBytePair(move.received, move.total)}`
			: "Downloading the file here…";
	if (move.kind === "storing") {
		const { step, done, total } = move.progress;
		const amount = total > 0 ? `, ${formatBytePair(done, total)}` : "…";
		return step === "writing" ? `Storing the file${amount}` : `Checking the file${amount}`;
	}
	if (move.kind === "checking")
		return move.total > 0
			? `Checking the file, ${formatBytePair(move.read, move.total)}`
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
}): React.ReactNode {
	if (!isPlaceKnown)
		return noList ? "Lesefluss cloud can't be checked right now." : "Checking Lesefluss cloud…";
	switch (current.kind) {
		case "device":
			return "This device only";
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
			return "Another of your devices";
	}
}

function RowNotice({
	state,
	move,
	isOnline,
	isRetrying,
	onRetryList,
	onRetryUpload,
	onCancelUpload,
	onRetryMove,
	newBookMoveFailed,
	canRetryNewBookMove,
	onDismissNewBookMove,
	onRetryNewBookMove,
}: {
	state: FileSyncState;
	move: MoveState;
	newBookMoveFailed: string | null;
	canRetryNewBookMove: boolean;
	onDismissNewBookMove: () => void;
	onRetryNewBookMove: () => void;
	isOnline: boolean;
	isRetrying: boolean;
	onRetryList: () => void;
	onRetryUpload: () => void;
	onCancelUpload: () => void;
	onRetryMove: (target: MoveTarget, options: MoveChoiceOptions) => void;
}) {
	if (move.kind === "failed") {
		const { retry, retryOptions = { removeOld: false } } = move;
		return (
			<div className="flex flex-col gap-2">
				<p role="alert" className="m-0 text-destructive text-sm">
					{move.message}
				</p>
				{retry && (
					<Button
						variant="outline"
						size="sm"
						className="self-start"
						onClick={() => onRetryMove(retry, retryOptions)}
					>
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
