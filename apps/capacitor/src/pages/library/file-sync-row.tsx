import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { Switch } from "@lesefluss/ui/switch";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useId, useState, useSyncExternalStore } from "react";
import { Card } from "@/components/card";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { useToast } from "@/components/toast";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import { hasStoragePlace } from "@/services/connectors/streamed-book";
import { syncKeys } from "@/services/db/hooks/query-keys";
import {
	useCloudStorage,
	useStopSyncingFile,
	useSyncedFiles,
} from "@/services/db/hooks/use-cloud-storage";
import type { Book } from "@/services/db/schema";
import { useIsOnline } from "@/services/social/cache";
import {
	cancelOriginalUpload,
	canSyncFile,
	dropStoredView,
	forgetOriginalUpload,
	getUploadView,
	loadOriginalUploads,
	originalFileBytes,
	retryOriginalUpload,
	startOriginalUpload,
	subscribeUploads,
	UPLOAD_REASONS,
} from "@/services/sync/original-upload";
import { formatBytePair, formatBytes } from "@/utils/format-bytes";
import { formatPercent } from "@/utils/format-percent";
import { type FileSyncState, fileSyncState } from "./file-sync-state";

export function useUploadView(bookId: string) {
	useEffect(() => {
		void loadOriginalUploads();
	}, []);
	const view = useCallback(() => getUploadView(bookId), [bookId]);
	return useSyncExternalStore(subscribeUploads, view, view);
}

/**
 * A book's own file against the account's synced copies, for Sync this file
 * and File location alike. `asksServer` off reads nothing from the server.
 */
export function useFileSyncState(book: Book, isLoggedIn: boolean, asksServer: boolean) {
	const view = useUploadView(book.id);
	const isOnline = useIsOnline();
	const { data: cloud } = useCloudStorage(asksServer);
	const syncedFiles = useSyncedFiles(asksServer);
	const listed = syncedFiles.data;
	const hasFileHere = canSyncFile(book);
	const filePath = book.filePath ?? "";
	const { data: fileBytes, isError: fileUnreadable } = useQuery({
		queryKey: syncKeys.originalBytes(filePath),
		queryFn: () => originalFileBytes(filePath),
		enabled: asksServer && hasFileHere,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	const files = listed ?? cloud?.syncedFiles ?? null;
	const entry = files?.files.find((file) => file.sha256 === book.sourceSha256);
	// markStored put the file into the held list, so any list from here on is the truth.
	const listedAfterStore = view?.phase === "stored" && !!listed;
	useEffect(() => {
		if (listedAfterStore) dropStoredView(book.id);
	}, [listedAfterStore, book.id]);
	const space = listed ?? cloud?.quota ?? null;
	const state = fileSyncState({
		isLoggedIn,
		isOnline,
		bytes: !hasFileHere ? null : fileUnreadable ? "unreadable" : (fileBytes ?? null),
		view,
		syncedBytes: files ? (entry?.bytes ?? false) : null,
		listFailed: syncedFiles.isError || (!isOnline && !listed),
		space: space ? { usedBytes: space.usedBytes, quotaBytes: space.quotaBytes } : null,
	});
	return { state, isOnline, hasFileHere, isListed: files !== null, isStored: !!entry, syncedFiles };
}

/**
 * "Sync this file" in Book details: a page book's own file, offered to the
 * account's other devices. A book from the user's storage has File location
 * in its place.
 */
export function FileSyncRow({ book, isLoggedIn }: { book: Book; isLoggedIn: boolean }) {
	const eligible = canSyncFile(book) && !hasStoragePlace(book);
	const { state, syncedFiles } = useFileSyncState(book, isLoggedIn, isLoggedIn && eligible);
	const stop = useStopSyncingFile();
	const { showToast } = useToast();
	const [isBusy, setIsBusy] = useState(false);
	if (!eligible) return null;

	// biome-ignore lint/style/noNonNullAssertion: canSyncFile checked it.
	const sha256 = book.sourceSha256!;

	const act = async (task: () => Promise<void>, failure: string) => {
		setIsBusy(true);
		try {
			await task();
		} catch {
			showToast(failure, "danger");
		} finally {
			setIsBusy(false);
		}
	};
	const turnOn = () =>
		act(() => startOriginalUpload(book), "Could not start the upload. Try again.");
	const turnOff = () => {
		if (state.kind === "synced") {
			void act(async () => {
				await forgetOriginalUpload(book.id);
				await stop.mutateAsync(sha256);
			}, "Could not stop syncing. Try again.");
			return;
		}
		void act(() => cancelOriginalUpload(book.id, sha256), "Could not turn this off. Try again.");
	};

	return (
		<Card className="mt-4">
			<SyncRowBody
				state={state}
				disabled={isBusy || stop.isPending}
				onCheckedChange={(on) => (on ? void turnOn() : turnOff())}
				onRetry={() =>
					state.kind === "no-list"
						? void syncedFiles.refetch()
						: void act(() => retryOriginalUpload(book.id), "Could not try again.")
				}
				onTurnOff={turnOff}
			/>
		</Card>
	);
}

const canSwitch = (state: FileSyncState) =>
	state.kind !== "signed-out" &&
	state.kind !== "unknown" &&
	state.kind !== "unreadable" &&
	state.kind !== "no-list";

const isOn = (state: FileSyncState) =>
	canSwitch(state) && state.kind !== "off" && state.kind !== "refused";

export function syncTitle(state: FileSyncState): string {
	switch (state.kind) {
		case "preparing":
			return `Preparing · ${formatPercent(state.share * 100)}`;
		case "uploading":
			return `Uploading · ${formatBytePair(state.sentBytes, state.bytes)}`;
		case "paused":
			return state.offline ? "Paused · no connection" : "Paused";
		case "synced":
			return `Synced · ${formatBytes(state.bytes)}`;
		case "failed":
			return "Upload stopped";
		case "signed-out":
		case "unreadable":
			return "Sync this file";
		case "unknown":
		case "no-list":
			return state.bytes === null
				? "Sync this file"
				: `Sync this file · ${formatBytes(state.bytes)}`;
		default:
			return `Sync this file · ${formatBytes(state.bytes)}`;
	}
}

export function SyncRowBody({
	state,
	disabled,
	onCheckedChange,
	onRetry,
	onTurnOff,
}: {
	state: FileSyncState;
	disabled: boolean;
	onCheckedChange: (on: boolean) => void;
	onRetry: () => void;
	onTurnOff: () => void;
}) {
	const switchId = useId();
	const label = syncTitle(state);
	const focus = useKeepFocus<HTMLDivElement>(`${state.kind}:${disabled}`);
	// Preparing shows its percent in the title only, so the bar fills once, with the upload.
	const progress =
		state.kind === "uploading" || state.kind === "paused"
			? (state.sentBytes / Math.max(1, state.bytes)) * 100
			: null;
	return (
		<div ref={focus.box} className="flex flex-col gap-2">
			<div className="flex items-center justify-between gap-3">
				<label htmlFor={switchId} className={`${LIST_ROW_LABEL} min-w-0 font-medium`}>
					{label}
				</label>
				<Switch
					id={switchId}
					checked={isOn(state)}
					disabled={disabled || !canSwitch(state)}
					onCheckedChange={onCheckedChange}
				/>
			</div>
			{progress !== null && (
				<Progress
					value={progress}
					aria-label="Upload progress"
					aria-valuetext={label}
					indicatorClassName={state.kind === "paused" ? "bg-muted-foreground/40" : undefined}
				/>
			)}
			<SyncRowSub state={state} />
			{state.kind === "no-list" && (
				<Button
					variant="outline"
					size="sm"
					className="self-start"
					disabled={disabled}
					onClick={onRetry}
				>
					Try again
				</Button>
			)}
			{state.kind === "failed" && (
				<div className="flex flex-col gap-2 md:flex-row">
					<Button
						variant="outline"
						size="sm"
						disabled={disabled}
						onClick={() => {
							focus.arm();
							onRetry();
						}}
					>
						Try again
					</Button>
					<Button
						variant="outline"
						size="sm"
						disabled={disabled}
						onClick={() => {
							focus.arm();
							onTurnOff();
						}}
					>
						Turn off
					</Button>
				</div>
			)}
		</div>
	);
}

export function SyncRowSub({ state }: { state: FileSyncState }) {
	switch (state.kind) {
		case "signed-out":
			return (
				<p className={LIST_ROW_SUB}>
					<Link to="/tabs/settings/sync" className="touch-hit text-primary underline">
						Sign in
					</Link>{" "}
					to sync files to your other devices.
				</p>
			);
		case "unknown":
			return <p className={LIST_ROW_SUB}>Checking your sync space…</p>;
		case "unreadable":
			return <p className="text-destructive text-sm">{UPLOAD_REASONS.unreadable}</p>;
		case "no-list":
			return <p className={LIST_ROW_SUB}>Your sync space can't be checked right now.</p>;
		case "off":
			return (
				<p className={LIST_ROW_SUB}>
					Lets your other devices show the pages.
					{state.space &&
						` Uses your sync space: ${formatBytes(Math.max(0, state.space.quotaBytes - state.space.usedBytes))} of ${formatBytes(state.space.quotaBytes)} free.`}
				</p>
			);
		case "preparing":
			return <p className={LIST_ROW_SUB}>Reads the file once before the upload starts.</p>;
		case "uploading":
			return <p className={LIST_ROW_SUB}>If the app closes, it continues where it stopped.</p>;
		case "paused":
			return (
				<p className={LIST_ROW_SUB}>
					{state.offline
						? "Continues on its own when you're back online."
						: "The connection broke off. Continues on its own in a moment."}
				</p>
			);
		case "synced":
			return (
				<p className={LIST_ROW_SUB}>
					Turning this off removes it from sync, never from this device.
				</p>
			);
		case "refused":
			return (
				<div className="flex flex-col gap-1 text-sm">
					<p className="text-destructive">
						Not enough sync space: needs {formatBytes(state.refusal.needed)},{" "}
						{formatBytes(state.refusal.free)} free of {formatBytes(state.refusal.quota)}.
					</p>
					<Link to="/tabs/settings/sync" className="touch-hit self-start text-primary underline">
						See what uses it
					</Link>
				</div>
			);
		case "failed":
			return <p className="text-destructive text-sm">{state.reason}</p>;
	}
}
