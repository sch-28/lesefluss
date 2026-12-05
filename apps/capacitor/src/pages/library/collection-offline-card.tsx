import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { HardDriveDownload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ReservedCard } from "@/components/reserved-card";
import { NO_PROGRESS, type SequentialProgress } from "@/services/batch/run-sequential";
import {
	collectionOfflineSplit,
	KeepRefused,
	keepCollectionOffline,
	streamCollectionAgain,
} from "@/services/connectors/collection-offline";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import type { Book, Collection } from "@/services/db/schema";
import { canKeepOriginals } from "@/services/originals";
import { keepFailedMessage, keepRefusedMessage } from "./keep-offline-row";

type RunState =
	| { kind: "idle" }
	| { kind: "running"; action: "keep" | "free"; progress: SequentialProgress }
	| {
			kind: "done";
			action: "keep" | "free";
			failures: { id: string; title: string; reason: string }[];
			error: string | null;
	  };

const keepError = (err: unknown) =>
	err instanceof KeepRefused
		? keepRefusedMessage(err.outcome)
		: keepFailedMessage(err instanceof Error ? err.message : "");

type Action = "keep" | "free";

const FAILED_HEADING: Record<Action, string> = { keep: "downloaded", free: "freed" };

function statusText(state: RunState, kept: number, streamed: number): string {
	if (state.kind === "running") {
		const { done, total, current } = state.progress;
		if (total === 0) return state.action === "keep" ? "Checking the free space…" : "Freeing…";
		const verb = state.action === "keep" ? "Downloading" : "Freeing";
		return `${verb} ${Math.min(done + 1, total)} of ${total}${current ? ` · ${current}` : ""}`;
	}
	if (kept === 0) return "Its books read from your storage as you go.";
	if (streamed === 0) return "All its books are on this device and read without a connection.";
	return `${kept} of ${kept + streamed} books are on this device.`;
}

/**
 * On a collection imported from the user's storage: Download all keeps every
 * streamed book on this device, Stream all frees them again.
 */
export function CollectionOfflineCard({
	collection,
	books,
}: {
	collection: Collection;
	books: readonly Book[];
}) {
	const { data: connections } = connectorHooks.useConnections();
	const [state, setState] = useState<RunState>({ kind: "idle" });
	const abort = useRef<AbortController | null>(null);
	useEffect(() => () => abort.current?.abort(), []);
	if (!collection.sourceConnectorId || !collection.sourcePath || !canKeepOriginals()) return null;
	if (connections === undefined) return <ReservedCard isPending height="4rem" className="mt-4" />;
	const { streamed, kept } = collectionOfflineSplit(books, connections);
	if (streamed.length === 0 && kept.length === 0 && state.kind !== "running") return null;

	const finish = (
		action: Action,
		failures: { item: Book; reason: string }[],
		error: string | null = null,
	) =>
		setState({
			kind: "done",
			action,
			failures: failures.map(({ item, reason }) => ({ id: item.id, title: item.title, reason })),
			error,
		});

	const keepAll = async () => {
		const controller = new AbortController();
		abort.current = controller;
		setState({ kind: "running", action: "keep", progress: NO_PROGRESS });
		try {
			const result = await keepCollectionOffline(streamed, {
				signal: controller.signal,
				describeError: keepError,
				onProgress: (progress) => setState({ kind: "running", action: "keep", progress }),
			});
			finish("keep", result.failures);
		} catch (err) {
			finish("keep", [], controller.signal.aborted ? null : keepError(err));
		}
	};

	const streamAll = async () => {
		setState({ kind: "running", action: "free", progress: NO_PROGRESS });
		const result = await streamCollectionAgain(kept, {
			describeError: () => "The file could not be removed. Try again.",
			onProgress: (progress) => setState({ kind: "running", action: "free", progress }),
		});
		finish("free", result.failures);
	};

	const isRunning = state.kind === "running";
	const status = statusText(state, kept.length, streamed.length);

	return (
		<div
			className="mt-4 flex flex-col gap-2 rounded-md bg-muted p-3 text-sm"
			data-testid="collection-offline"
		>
			<div className="flex min-h-10 items-start gap-2 text-muted-foreground">
				<HardDriveDownload className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
				<span className="min-w-0 flex-1" aria-live="polite">
					{status}
				</span>
				{isRunning ? (
					state.action === "keep" && (
						<Button
							variant="ghost"
							size="sm"
							className="-my-1 shrink-0"
							onClick={() => abort.current?.abort()}
						>
							Cancel
						</Button>
					)
				) : (
					<>
						{streamed.length > 0 && (
							<Button
								variant="ghost"
								size="sm"
								className="-my-1 shrink-0"
								onClick={() => void keepAll()}
							>
								Download all
							</Button>
						)}
						{kept.length > 0 && (
							<Button
								variant="ghost"
								size="sm"
								className="-my-1 shrink-0"
								onClick={() => void streamAll()}
							>
								Stream all
							</Button>
						)}
					</>
				)}
			</div>
			{isRunning && state.progress.total > 0 && (
				<Progress
					value={(state.progress.done / state.progress.total) * 100}
					aria-label={state.action === "keep" ? "Download all progress" : "Stream all progress"}
					aria-valuetext={status}
				/>
			)}
			{state.kind === "done" && (state.error || state.failures.length > 0) && (
				<div role="alert" className="text-destructive">
					{state.error ?? (
						<>
							<p>
								{state.failures.length === 1 ? "1 book was" : `${state.failures.length} books were`}{" "}
								not {FAILED_HEADING[state.action]}:
							</p>
							<ul className="mt-1 list-disc pl-5">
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
		</div>
	);
}
