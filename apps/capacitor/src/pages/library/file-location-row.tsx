import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { Card } from "@/components/card";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { ReservedCard } from "@/components/reserved-card";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import {
	fileLocationOf,
	moveToYourStorage,
	stopBeforeStored,
} from "@/services/connectors/file-location";
import { hasStoragePlace, storageReachOf } from "@/services/connectors/streamed-book";
import { syncKeys } from "@/services/db/hooks/query-keys";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import type { Book } from "@/services/db/schema";
import { SYNC_ENABLED } from "@/services/sync";
import { retryOriginalUpload, startOriginalUpload } from "@/services/sync/original-upload";
import { formatBytePair } from "@/utils/format-bytes";
import { SyncRowSub, syncTitle, useFileSyncState } from "./file-sync-row";
import type { FileSyncState } from "./file-sync-state";
import { ERROR_TOASTS } from "./import-errors";

type Choice = "yours" | "lesefluss";

type MoveState =
	| { kind: "idle" }
	| { kind: "checking"; read: number; total: number }
	| { kind: "failed"; message: string };

const IS_IN_LESEFLUSS: ReadonlySet<FileSyncState["kind"]> = new Set([
	"preparing",
	"uploading",
	"paused",
	"synced",
	"failed",
]);

const MOVE_REFUSED = {
	different:
		"The file in your storage isn't this book's file any more. The copy in Lesefluss storage stays.",
	gone: "This book is no longer in your library.",
	storedElsewhere:
		"The file reached Lesefluss storage meanwhile. Choose Your storage on a device where this connection is set up.",
} as const;

function moveFailedMessage(code: string): string {
	if (code === "SOURCE_NO_RANGES")
		return "Your storage can't send this file in parts, so it can't be checked. The copy in Lesefluss storage stays.";
	const why = (ERROR_TOASTS[code]?.msg ?? "The file in your storage couldn't be read").replace(
		/\. Nothing was saved\b.*$/,
		"",
	);
	return `${why}. The copy in Lesefluss storage stays.`;
}

/**
 * "File location" in Book details, for a page book from the user's storage:
 * read from there and use no sync space, or kept in Lesefluss storage too.
 * Leaving Lesefluss storage removes its copy only once the file in the user's
 * storage proved to be the same file.
 */
export function FileLocationRow({ book, isLoggedIn }: { book: Book; isLoggedIn: boolean }) {
	const connections = connectorHooks.useConnections().data;
	if (!hasStoragePlace(book) || book.isCopy) return null;
	const canSync = isLoggedIn && SYNC_ENABLED;
	return (
		<ReservedCard
			isPending={connections === undefined}
			shape={<FileLocationCard book={book} isLoggedIn={canSync} label={null} reach="checking" />}
			className="mt-4"
		>
			<FileLocationCard
				book={book}
				isLoggedIn={canSync}
				label={connections?.find((c) => c.id === book.sourceConnectorId)?.label ?? null}
				reach={storageReachOf(book, connections)}
				className="mt-4"
			/>
		</ReservedCard>
	);
}

function FileLocationCard({
	book,
	isLoggedIn,
	label,
	reach,
	className,
}: {
	book: Book;
	isLoggedIn: boolean;
	label: string | null;
	reach: ReturnType<typeof storageReachOf>;
	className?: string;
}) {
	const groupId = useId();
	const queryClient = useQueryClient();
	const asksServer = isLoggedIn && !!book.sourceSha256;
	const {
		state,
		isOnline,
		hasFileHere,
		isListed,
		isStored: isListedStored,
		syncedFiles,
	} = useFileSyncState(book, isLoggedIn, asksServer);
	const [move, setMove] = useState<MoveState>({ kind: "idle" });
	const [isBusy, setIsBusy] = useState(false);
	const abort = useRef<AbortController | null>(null);
	useEffect(() => () => abort.current?.abort(), []);
	const focus = useKeepFocus<HTMLDivElement>(`${move.kind}:${isBusy}`);

	const isInLesefluss = IS_IN_LESEFLUSS.has(state.kind);
	// Until the server's list answers, a stored copy can't be told from none: neither option is shown as chosen.
	const choice: Choice | null = isInLesefluss
		? "lesefluss"
		: asksServer && !isListed
			? null
			: "yours";
	const isStored = isListedStored || state.kind === "synced";
	const location = fileLocationOf({ book, isSynced: choice === "lesefluss", reach });

	const toLesefluss = async () => {
		focus.arm();
		setIsBusy(true);
		try {
			await startOriginalUpload(book);
		} catch {
			setMove({ kind: "failed", message: "Could not start the upload. Try again." });
		} finally {
			setIsBusy(false);
		}
	};

	const toYours = async () => {
		focus.arm();
		// biome-ignore lint/style/noNonNullAssertion: asksServer checked it.
		const sha256 = book.sourceSha256!;
		if (!isStored) {
			setIsBusy(true);
			try {
				const outcome = await stopBeforeStored(book.id, sha256);
				if (outcome === "stopped") return;
			} catch {
				setMove({ kind: "failed", message: "Could not check Lesefluss storage. Try again." });
				return;
			} finally {
				setIsBusy(false);
				void queryClient.invalidateQueries({ queryKey: syncKeys.syncedFiles });
				void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
			}
			if (reach !== "here") {
				setMove({ kind: "failed", message: MOVE_REFUSED.storedElsewhere });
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
			setMove(
				outcome === "moved" ? { kind: "idle" } : { kind: "failed", message: MOVE_REFUSED[outcome] },
			);
		} catch (err) {
			if (controller.signal.aborted) return;
			const code = err instanceof Error ? err.message : "";
			setMove(
				code === "CANCELLED"
					? { kind: "idle" }
					: { kind: "failed", message: moveFailedMessage(code) },
			);
		}
	};

	const cancelMove = () => {
		focus.arm();
		abort.current?.abort();
		setMove({ kind: "idle" });
	};

	const isChecking = move.kind === "checking";
	const canPickLesefluss =
		isLoggedIn && isOnline && hasFileHere && (state.kind === "off" || state.kind === "refused");
	const canPickYours =
		choice === "lesefluss" && !isChecking && isOnline && (!isStored || reach === "here");
	const progress =
		state.kind === "uploading" || state.kind === "paused"
			? (state.sentBytes / Math.max(1, state.bytes)) * 100
			: null;

	return (
		<Card className={className}>
			<div ref={focus.box} className="flex flex-col gap-3" data-testid="file-location">
				<p id={groupId} className={`${LIST_ROW_LABEL} m-0 font-medium`}>
					File location
				</p>
				<RadioGroup
					aria-labelledby={groupId}
					value={choice ?? ""}
					disabled={isBusy || isChecking}
					onValueChange={(value) => {
						if (value === choice) return;
						if (value === "lesefluss") void toLesefluss();
						else void toYours();
					}}
					className="gap-3"
				>
					<LocationOption
						value="yours"
						title={label === null ? "Your storage" : `Your storage · ${label}`}
						disabled={choice !== "yours" && !canPickYours}
						sub={
							location === "not-connected"
								? `${label ?? "Its connection"} isn't set up on this device.`
								: choice === "yours"
									? book.filePath
										? "The file is in your storage, and Keep offline holds a copy on this device. Uses no sync space."
										: "Reads from your storage. Uses no sync space."
									: isStored && reach !== "here"
										? "Can be chosen on a device where this connection is set up."
										: "Removes the copy in Lesefluss storage once the file in your storage is checked."
						}
						action={
							location === "not-connected" ? (
								<Link to="/tabs/settings/storage" className="touch-hit text-primary underline">
									Your storage
								</Link>
							) : null
						}
					/>
					{isLoggedIn && (
						<LocationOption
							value="lesefluss"
							title={
								choice === "lesefluss"
									? `Lesefluss storage · ${syncTitle(state)}`
									: "Lesefluss storage"
							}
							disabled={choice !== "lesefluss" && !canPickLesefluss}
							sub={
								choice === "yours" && !hasFileHere
									? "Turn on Keep offline first: the copy is uploaded from this device."
									: null
							}
							body={
								choice === "yours" && !hasFileHere ? null : state.kind === "synced" ? (
									<p className={`${LIST_ROW_SUB} m-0`}>
										Kept for your other devices. Uses your sync space.
									</p>
								) : (
									<SyncRowSub state={state} />
								)
							}
						/>
					)}
				</RadioGroup>
				{!isLoggedIn && (
					<p className={`${LIST_ROW_SUB} m-0`}>
						<Link to="/tabs/settings/sync" className="touch-hit text-primary underline">
							Sign in
						</Link>{" "}
						to keep a copy in Lesefluss storage too.
					</p>
				)}
				{progress !== null && (
					<Progress
						value={progress}
						aria-label="Upload progress"
						aria-valuetext={syncTitle(state)}
					/>
				)}
				{isChecking && (
					<div className="flex items-center gap-3">
						<div className="min-w-0 flex-1">
							<p className={`${LIST_ROW_SUB} m-0`} role="status">
								{move.total > 0
									? `Checking the file in your storage · ${formatBytePair(move.read, move.total)}`
									: "Checking the file in your storage…"}
							</p>
							<Progress
								value={(move.read / Math.max(1, move.total)) * 100}
								className="mt-2 h-1"
								aria-label="Check progress"
							/>
						</div>
						<Button variant="outline" size="sm" onClick={cancelMove}>
							Cancel
						</Button>
					</div>
				)}
				{state.kind === "no-list" && asksServer && isOnline && (
					<Button
						variant="outline"
						size="sm"
						className="self-start"
						disabled={syncedFiles.isFetching}
						onClick={() => void syncedFiles.refetch()}
					>
						Try again
					</Button>
				)}
				{state.kind === "failed" && (
					<Button
						variant="outline"
						size="sm"
						className="self-start"
						disabled={isBusy}
						onClick={() => void retryOriginalUpload(book.id)}
					>
						Try again
					</Button>
				)}
				{move.kind === "failed" && (
					<p role="alert" className="m-0 text-destructive text-sm">
						{move.message}
					</p>
				)}
			</div>
		</Card>
	);
}

function LocationOption({
	value,
	title,
	sub,
	body,
	action,
	disabled,
}: {
	value: Choice;
	title: string;
	sub?: string | null;
	body?: React.ReactNode;
	action?: React.ReactNode;
	disabled: boolean;
}) {
	const id = useId();
	return (
		<div className="flex items-start gap-3">
			<RadioGroupItem id={id} value={value} disabled={disabled} className="mt-1" />
			<div className="min-w-0 flex-1">
				<label htmlFor={id} className={`${LIST_ROW_LABEL} block`}>
					{title}
				</label>
				{sub && (
					<p className={`${LIST_ROW_SUB} m-0`}>
						{sub}
						{action && " "}
						{action}
					</p>
				)}
				{body}
			</div>
		</div>
	);
}
