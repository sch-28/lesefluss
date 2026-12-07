import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useIsForeground } from "@/hooks/use-is-foreground";
import { importErrorReason } from "@/pages/library/import-errors";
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
	| { kind: "failed"; code: string; bookId: string };

type StorageFingerprints = {
	state: FingerprintsState;
	/** The fingerprints these runs found, by book id. */
	shas: ReadonlyMap<string, string>;
	retry: () => void;
};

/**
 * Fingerprints these books from the user's storage one after the other while
 * `enabled`, and shows how far it got. A run keeps going when the caller goes
 * away; only the next book is not started then. A read the OS cuts off while
 * the app is in the background starts again once on return.
 */
export function useStorageFingerprints(
	bookIds: readonly string[],
	enabled: boolean,
): StorageFingerprints {
	useSyncExternalStore(subscribeFingerprintRuns, fingerprintRunsVersion);
	const [attempt, setAttempt] = useState(0);
	const key = bookIds.join("\n");
	const state = stateOf(bookIds);
	const [wasAway, setWasAway] = useState(false);
	const isReading = enabled && state.kind === "running";
	const isForeground = useIsForeground(() => {
		if (isReading) setWasAway(true);
	});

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

	const isCutOff = wasAway && state.kind === "failed" && isConnectionLoss(state.code);
	if (wasAway && state.kind !== "running" && !isCutOff) setWasAway(false);
	const resumes = enabled && isForeground && isCutOff;
	useEffect(() => {
		if (!resumes) return;
		// Started here, so the failure never shows before the new run does.
		for (const id of key.split("\n")) {
			if (fingerprintRunOf(id)?.kind === "failed") void fingerprintStorageBook(id).catch(() => {});
		}
		setWasAway(false);
		setAttempt((n) => n + 1);
	}, [resumes, key]);

	const doneKey = bookIds
		.flatMap((id) => {
			const run = fingerprintRunOf(id);
			return run?.kind === "done" ? [`${id} ${run.sha256}`] : [];
		})
		.join("\n");
	const shas = useMemo(
		() =>
			new Map(
				doneKey ? doneKey.split("\n").map((line) => line.split(" ") as [string, string]) : [],
			),
		[doneKey],
	);

	return {
		state: enabled && isCutOff ? resumingOf(bookIds) : state,
		shas,
		retry: () => setAttempt((n) => n + 1),
	};
}

function stateOf(bookIds: readonly string[]): FingerprintsState {
	const runs = bookIds.map((id) => [id, fingerprintRunOf(id)] as const);
	const failed = runs.find(([, r]) => r?.kind === "failed");
	if (failed?.[1]?.kind === "failed") {
		return { kind: "failed", code: failed[1].code, bookId: failed[0] };
	}
	const done = runs.filter(([, r]) => r?.kind === "done").length;
	if (done === bookIds.length) return { kind: "ready" };
	const running = runs.find(([, r]) => r?.kind === "running")?.[1];
	const percent =
		running?.kind === "running" && running.total
			? Math.min(100, Math.round((running.read / running.total) * 100))
			: null;
	return { kind: "running", percent, done, count: bookIds.length };
}

/** What the OS cutting the connection in the background looks like; a missing or other file fails the same way on return. */
const isConnectionLoss = (code: string) =>
	code === "SOURCE_UNREACHABLE" ||
	code === "FINGERPRINT_NOT_SENT" ||
	importErrorReason(code) === null;

const resumingOf = (bookIds: readonly string[]): FingerprintsState => ({
	kind: "running",
	percent: null,
	done: bookIds.filter((id) => fingerprintRunOf(id)?.kind === "done").length,
	count: bookIds.length,
});

/** Only what the import's texts in ERROR_TOASTS don't say, or say about importing. */
const FINGERPRINT_FAILURES: Record<string, string> = {
	SOURCE_NO_RANGES: "This storage only hands out whole files, so the file can't be read here.",
	IMPORT_TOO_LARGE: "The file is too large to read through from your storage.",
	FINGERPRINT_OTHER_FILE: "The file in your storage is not the one this book was made from.",
	FINGERPRINT_NOT_SENT: "The file was read, but it didn't reach the server. Try again.",
};

export const fingerprintFailureText = (code: string) => {
	const own = FINGERPRINT_FAILURES[code];
	if (own) return own;
	const reason = importErrorReason(code);
	return reason ? `${reason}.` : "Couldn't read the file from your storage. Try again.";
};

const READ_FAILURE_CODES = [
	...Object.keys(FINGERPRINT_FAILURES),
	"SOURCE_NOT_SET_UP",
	"SOURCE_UNREACHABLE",
	"SOURCE_LOGIN_NEEDED",
	"SOURCE_LOGIN_REJECTED",
	"SOURCE_NO_PERMISSION",
	"SOURCE_NOT_FOUND",
	"SOURCE_BAD_ANSWER",
	"SOURCE_REFUSED",
	"",
];

/** The code whose failure text is longest, for a hidden note that holds the height a failure takes. */
export const LONGEST_FINGERPRINT_FAILURE = READ_FAILURE_CODES.reduce((longest, code) =>
	fingerprintFailureText(code).length > fingerprintFailureText(longest).length ? code : longest,
);

/** The quiet line while the file is read, or what went wrong with a Retry; nothing once ready. */
export function StorageFingerprintNote({
	state,
	onRetry,
	failedLead,
}: {
	state: FingerprintsState;
	onRetry: () => void;
	/** Before the failure, e.g. which book it is when the note stands for several. */
	failedLead?: (bookId: string) => string | undefined;
}) {
	if (state.kind === "ready") return null;
	if (state.kind === "failed") {
		const lead = failedLead?.(state.bookId);
		return (
			<div className="flex flex-col gap-2" data-testid="storage-fingerprint-failed">
				<p className="m-0 text-muted-foreground text-sm" role="alert">
					{lead ? `${lead} ` : ""}
					{fingerprintFailureText(state.code)}
				</p>
				<Button variant="outline" size="sm" className="md:self-start" onClick={onRetry}>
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
			<Progress value={state.percent ?? 0} aria-label="Reading the file" className="h-1" />
		</div>
	);
}
