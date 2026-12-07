import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
	fingerprintRunOf,
	fingerprintRunsVersion,
	fingerprintStorageBook,
	subscribeFingerprintRuns,
} from "@/services/connectors/storage-fingerprint";
import { hasStoragePlace } from "@/services/connectors/streamed-book";
import type { Book } from "@/services/db/schema";

/** An own book read from the user's storage whose file friends' copies can't be matched to yet. */
export const needsStorageFingerprint = (
	book: Parameters<typeof hasStoragePlace>[0] & Pick<Book, "sourceSha256" | "isCopy">,
) => hasStoragePlace(book) && !book.isCopy && !book.sourceSha256;

export type FingerprintsState =
	| { kind: "ready" }
	| { kind: "running"; percent: number | null; done: number; count: number }
	| { kind: "failed"; code: string };

/**
 * Fingerprints these books from the user's storage one after the other while
 * `enabled`, and shows how far it got. A run keeps going when the caller goes
 * away; only the next book is not started then.
 */
export function useStorageFingerprints(
	bookIds: readonly string[],
	enabled: boolean,
): { state: FingerprintsState; retry: () => void } {
	useSyncExternalStore(subscribeFingerprintRuns, fingerprintRunsVersion);
	const [attempt, setAttempt] = useState(0);
	const key = bookIds.join("\n");

	// biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the ids, `attempt` restarts after a failure
	useEffect(() => {
		if (!enabled || !key) return;
		let isCancelled = false;
		void (async () => {
			for (const id of key.split("\n")) {
				if (isCancelled) return;
				if (fingerprintRunOf(id)?.kind === "done") continue;
				try {
					await fingerprintStorageBook(id);
				} catch {
					return;
				}
			}
		})();
		return () => {
			isCancelled = true;
		};
	}, [enabled, key, attempt]);

	return { state: stateOf(bookIds), retry: () => setAttempt((n) => n + 1) };
}

function stateOf(bookIds: readonly string[]): FingerprintsState {
	const runs = bookIds.map(fingerprintRunOf);
	const failed = runs.find((r) => r?.kind === "failed");
	if (failed?.kind === "failed") return { kind: "failed", code: failed.code };
	const done = runs.filter((r) => r?.kind === "done").length;
	if (done === bookIds.length) return { kind: "ready" };
	const running = runs.find((r) => r?.kind === "running");
	const percent =
		running?.kind === "running" && running.total
			? Math.min(100, Math.round((running.read / running.total) * 100))
			: null;
	return { kind: "running", percent, done, count: bookIds.length };
}

const FAILURE_TEXT: Record<string, string> = {
	SOURCE_NOT_SET_UP: "This book's storage is no longer set up on this device.",
	SOURCE_NOT_FOUND: "The file is no longer at its place in your storage.",
	SOURCE_UNREACHABLE: "Couldn't reach your storage. Check the connection and try again.",
	SOURCE_LOGIN_NEEDED: "Your storage wants a sign-in. Check it in Settings, then try again.",
	SOURCE_LOGIN_REJECTED: "Your storage turned the sign-in down. Check it in Settings.",
	SOURCE_NO_PERMISSION: "Your storage doesn't let Lesefluss read this file.",
	SOURCE_NO_RANGES: "This storage only hands out whole files, so the file can't be read here.",
	IMPORT_TOO_LARGE: "The file is too large to read through from your storage.",
	FINGERPRINT_OTHER_FILE: "The file in your storage is not the one this book was made from.",
	FINGERPRINT_NOT_SENT: "The file is known now, but it didn't reach the server. Try again.",
};

export const fingerprintFailureText = (code: string) =>
	FAILURE_TEXT[code] ?? "Couldn't read the file from your storage. Try again.";

/** The quiet line while the file is read, or what went wrong with a Retry; nothing once ready. */
export function StorageFingerprintNote({
	state,
	onRetry,
}: {
	state: FingerprintsState;
	onRetry: () => void;
}) {
	if (state.kind === "ready") return null;
	if (state.kind === "failed") {
		return (
			<div className="flex flex-col items-start gap-2" data-testid="storage-fingerprint-failed">
				<p className="m-0 text-muted-foreground text-sm" role="alert">
					{fingerprintFailureText(state.code)}
				</p>
				<Button variant="outline" size="sm" onClick={onRetry}>
					Retry
				</Button>
			</div>
		);
	}
	const lead =
		state.count > 1
			? `Reading ${state.done + 1} of ${state.count} files from your storage once, so friends' copies match them.`
			: "Reading the file from your storage once, so friends' copies match it.";
	return (
		<div className="flex flex-col gap-2" data-testid="storage-fingerprint-running">
			<p className="m-0 text-muted-foreground text-sm" aria-live="polite">
				{lead} Nothing is kept on this device.
			</p>
			<Progress value={state.percent ?? 0} aria-label="Reading the file" className="h-1 max-w-60" />
		</div>
	);
}
