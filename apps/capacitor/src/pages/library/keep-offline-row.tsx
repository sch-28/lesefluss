import { Progress } from "@lesefluss/ui/progress";
import { Switch } from "@lesefluss/ui/switch";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Card } from "@/components/card";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { ReservedCard } from "@/components/reserved-card";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import type { AttachOutcome } from "@/services/book-import/page-book-link";
import {
	keepBookOffline,
	stopKeepingOffline,
	storageReachOf,
} from "@/services/connectors/streamed-book";
import { bookKeys, syncKeys } from "@/services/db/hooks/query-keys";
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

type KeepState =
	| { kind: "idle" }
	| { kind: "downloading"; received: number; total: number }
	| { kind: "adding"; pct: number }
	| { kind: "failed"; message: string };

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

/**
 * "Keep offline" in Book details, for a page book in the user's storage whose
 * connection is set up here: on downloads the whole file so the book reads
 * without a connection, off frees it and the book streams again.
 */
export function KeepOfflineRow({ book }: { book: Book }) {
	const reach = storageReachOf(book, connectorHooks.useConnections().data);
	if (reach === "none" || !canKeepOriginals()) return null;
	return (
		<ReservedCard isPending={reach === "checking"} height="7rem" className="mt-4">
			{reach === "here" ? <KeepOfflineCard book={book} /> : null}
		</ReservedCard>
	);
}

function KeepOfflineCard({ book }: { book: Book }) {
	const switchId = useId();
	const queryClient = useQueryClient();
	const [state, setState] = useState<KeepState>({ kind: "idle" });
	const [isFreeing, setIsFreeing] = useState(false);
	const abort = useRef<AbortController | null>(null);
	useEffect(() => () => abort.current?.abort(), []);
	const isUploading = useIsUploading(book.id);
	const filePath = book.filePath ?? "";
	const { data: keptBytes } = useQuery({
		queryKey: syncKeys.originalBytes(filePath),
		queryFn: () => originalFileBytes(filePath),
		enabled: !!book.filePath,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	const focus = useKeepFocus<HTMLDivElement>(`${state.kind}:${!!book.filePath}`);
	const isKept = !!book.filePath;
	const isWorking = state.kind === "downloading" || state.kind === "adding";

	const turnOn = async () => {
		focus.arm();
		const controller = new AbortController();
		abort.current = controller;
		setState({ kind: "downloading", received: 0, total: 0 });
		try {
			const outcome = await keepBookOffline(book, {
				signal: controller.signal,
				onProgress: ({ received, total, copied }) => {
					if (controller.signal.aborted) return;
					setState(
						copied === null
							? { kind: "downloading", received, total }
							: { kind: "adding", pct: copied },
					);
				},
			});
			if (controller.signal.aborted) return;
			await queryClient.invalidateQueries({ queryKey: bookKeys.detail(book.id) });
			setState(
				outcome === "attached" ? { kind: "idle" } : { kind: "failed", message: REFUSED[outcome] },
			);
		} catch (err) {
			if (controller.signal.aborted) return;
			const code = err instanceof Error ? err.message : "";
			setState(
				code === "CANCELLED"
					? { kind: "idle" }
					: { kind: "failed", message: keepFailedMessage(code) },
			);
		}
	};

	const cancel = () => {
		focus.arm();
		abort.current?.abort();
		setState({ kind: "idle" });
	};

	const turnOff = async () => {
		focus.arm();
		setIsFreeing(true);
		try {
			await stopKeepingOffline(book.id);
			setState({ kind: "idle" });
		} catch {
			setState({ kind: "failed", message: "The file could not be removed. Try again." });
		} finally {
			setIsFreeing(false);
		}
	};

	const title =
		state.kind === "downloading"
			? state.total > 0
				? `Downloading · ${formatBytePair(state.received, state.total)}`
				: "Downloading…"
			: state.kind === "adding"
				? `Adding the file · ${state.pct}%`
				: isKept && keptBytes
					? `Keep offline · ${formatBytes(keptBytes)}`
					: "Keep offline";
	const progress =
		state.kind === "downloading"
			? (state.received / Math.max(1, state.total)) * 100
			: state.kind === "adding"
				? state.pct
				: null;

	return (
		<Card className="mt-4">
			<div ref={focus.box} className="flex flex-col gap-2" data-testid="keep-offline">
				<div className="flex items-center justify-between gap-3">
					<label htmlFor={switchId} className={`${LIST_ROW_LABEL} min-w-0 font-medium`}>
						{title}
					</label>
					<Switch
						id={switchId}
						checked={isKept || isWorking}
						disabled={isFreeing || state.kind === "adding" || (isKept && isUploading)}
						onCheckedChange={(on) => {
							if (on) void turnOn();
							else if (isWorking) cancel();
							else void turnOff();
						}}
					/>
				</div>
				{progress !== null && (
					<Progress value={progress} aria-label="Keep offline progress" aria-valuetext={title} />
				)}
				{state.kind === "failed" ? (
					<p role="alert" className="text-destructive text-sm">
						{state.message}
					</p>
				) : (
					<p className={LIST_ROW_SUB}>
						{state.kind === "downloading"
							? "Turning this off stops the download."
							: state.kind === "adding"
								? "Checks the file is this book's."
								: isKept
									? isUploading
										? "Can be turned off once the file's upload to sync is done."
										: "On this device, so it reads without a connection. Off frees the space; it then reads from your storage."
									: "Reads from your storage as you go. Turn on to download it to this device."}
					</p>
				)}
			</div>
		</Card>
	);
}
