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
import { hasStoragePlace } from "@/services/connectors/streamed-book";
import { writeAccess } from "@/services/connectors/write-access";
import { syncKeys } from "@/services/db/hooks/query-keys";
import { useStopSyncingFile } from "@/services/db/hooks/use-cloud-storage";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import type { Book } from "@/services/db/schema";
import { useBuddyReads } from "@/services/social/buddy-reads";
import {
	forgetOriginalUpload,
	retryOriginalUpload,
	startOriginalUpload,
} from "@/services/sync/original-upload";
import { formatBytePair, formatBytes } from "@/utils/format-bytes";
import { formatPercent } from "@/utils/format-percent";
import type { FileSyncState } from "./file-sync-state";
import { importErrorReason } from "./import-errors";
import { MoveSheet } from "./move-sheet";
import { type MoveTarget, moveTargets, readersOf } from "./move-targets";
import { useFileSyncState } from "./use-file-sync-state";

type MoveState =
	| { kind: "idle" }
	| { kind: "busy"; title: string }
	| { kind: "checking"; read: number; total: number }
	| { kind: "failed"; message: string };

const MOVE_REFUSED = {
	different:
		"The file in your storage isn't this book's file any more. The copy in Lesefluss cloud stays.",
	gone: "This book is no longer in your library.",
	storedElsewhere:
		"The file reached Lesefluss cloud meanwhile. Move it on a device where this connection is set up.",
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

	const placeConnectionId = hasStoragePlace(book) ? (book.sourceConnectorId ?? null) : null;
	const placeConnection = connections?.find((c) => c.id === placeConnectionId);
	const current = storedPlaceOf({
		book,
		isInCloud: state.kind === "synced" || isStored,
		placeConnectionId,
	});
	// Until the server's list answers, a copy in Lesefluss cloud can't be told from none.
	const isPlaceKnown = !asksServer || sync.isListed || current.kind === "cloud";
	const isUploading = UPLOADING.has(state.kind);
	const isMoving = isUploading || move.kind === "checking" || move.kind === "busy";
	const reads = useBuddyReads(isLoggedIn && isSheetOpen && current.kind === "cloud");
	// biome-ignore lint/style/noNonNullAssertion: an own page book always carries its fingerprint.
	const sha256 = book.sourceSha256!;

	const fail = (message: string) => setMove({ kind: "failed", message });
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

	const runMove = (target: MoveTarget) => {
		setIsSheetOpen(false);
		focus.arm();
		if (target.move === "upload") void toCloud();
		else if (target.move === "stop-syncing") void toDevice();
		else if (target.move === "to-place") void toPlace();
	};

	const cancel = () => {
		focus.arm();
		if (move.kind === "checking") {
			abort.current?.abort();
			setMove({ kind: "idle" });
			return;
		}
		setMove({ kind: "busy", title: "Stopping the move" });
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
				readers: current.kind !== "cloud" ? [] : reads.data ? readersOf(reads.data, book) : null,
				readersFailed: reads.isError,
			})
		: [];

	const label = placeConnection?.label ?? "Your storage";
	const progress = progressOf(state, move);
	return (
		<div
			ref={focus.box}
			data-testid="stored-in"
			className="flex flex-col gap-2 border-border border-t pt-3"
		>
			<div className="flex items-center justify-between gap-3">
				<div className="min-w-0">
					<p className={`${LIST_ROW_LABEL} m-0 truncate font-medium`}>
						{isMoving ? movingTitle(move, label) : "Stored in"}
					</p>
					<p
						className={`${LIST_ROW_SUB} m-0 ${isMoving ? "truncate" : "break-words"}`}
						role={isMoving ? "status" : undefined}
					>
						{isMoving
							? movingText(state, move)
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
			/>
			<MoveSheet
				isOpen={isSheetOpen}
				onClose={() => setIsSheetOpen(false)}
				title={book.title}
				targets={targets}
				onMove={runMove}
			/>
		</div>
	);
}

function progressOf(state: FileSyncState, move: MoveState): number | null {
	if (move.kind === "checking") return (move.read / Math.max(1, move.total)) * 100;
	if (state.kind === "uploading" || state.kind === "paused")
		return (state.sentBytes / Math.max(1, state.bytes)) * 100;
	if (state.kind === "preparing") return 0;
	return null;
}

function movingTitle(move: MoveState, label: string): string {
	if (move.kind === "busy") return move.title;
	return move.kind === "checking" ? `Moving to ${label}` : "Moving to Lesefluss cloud";
}

function movingText(state: FileSyncState, move: MoveState): string {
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
}: {
	state: FileSyncState;
	move: MoveState;
	isOnline: boolean;
	isRetrying: boolean;
	onRetryList: () => void;
	onRetryUpload: () => void;
	onCancelUpload: () => void;
}) {
	if (move.kind === "failed")
		return (
			<p role="alert" className="m-0 text-destructive text-sm">
				{move.message}
			</p>
		);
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
