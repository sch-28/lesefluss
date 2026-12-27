import type { BookFileFormat } from "@lesefluss/book-import";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../../../components/toast";
import {
	type SequentialProgress as BatchProgress,
	NO_PROGRESS,
} from "../../../services/batch/run-sequential";
import {
	batchPickerKind,
	importScannedFile,
	pickBookFolder,
	probeScannedFile,
} from "../../../services/book-import";
import { bookKeys, collectionKeys } from "../../../services/db/hooks/query-keys";
import {
	appendBooksToCollection,
	fillCollectionSlot,
	type ImportSlot,
} from "../../../services/db/queries/collections";
import { scheduleSyncPush } from "../../../services/sync";
import { log } from "../../../utils/log";
import { ALERT_SUPPRESSED, ERROR_TOASTS } from "../import-errors";
import {
	applyProbe,
	type Candidate,
	candidateKey,
	type DuplicateKind,
	duplicatesOf,
	type FormatCount,
	formatCounts,
	normalizeTitle,
	setSelection,
	toCandidates,
	toggleCandidate,
	twinFileKeys,
} from "./candidates";
import { BATCH_IMPORT_COPY, type BatchImportCopy } from "./copy";
import { type BatchResult, runBatchImport } from "./run-import";

export type FolderImportPhase = "idle" | "scanning" | "review" | "importing" | "done";

type UseFolderImport = {
	phase: FolderImportPhase;
	copy: BatchImportCopy;
	candidates: Candidate[];
	formats: FormatCount[];
	selectedCount: number;
	/** Files still waiting to be probed; 0 once every card is filled in. */
	pendingProbes: number;
	/** The scan stopped at its ceiling, so the folder holds more than this. */
	truncated: boolean;
	/** Files of the scan that are no book. */
	otherFiles: number;
	progress: BatchProgress;
	result: BatchResult | null;
	/** Books of the run that were here already and only joined the collection. */
	joinedOwned: number;
	duplicates: ReadonlyMap<string, DuplicateKind>;
	/** Cards whose file another card also holds. */
	twins: ReadonlySet<string>;
	start: () => void;
	toggle: (key: string) => void;
	selectAll: (selected: boolean, format?: BookFileFormat) => void;
	beginImport: () => void;
	cancelImport: () => void;
	close: () => void;
};

/**
 * Drives a folder import from picker to library.
 *
 * `existingTitles` comes from the caller's already-loaded library, so duplicate
 * detection costs no extra query. Each book imported joins `targetCollectionId`
 * as it is written, so a cancelled run leaves its books in the collection too;
 * a single file takes `targetSlot`, the empty place the import was started from.
 */
export function useFolderImport(
	existingTitles: ReadonlySet<string>,
	onClose: () => void,
	targetCollectionId?: string,
	targetSlot?: ImportSlot,
): UseFolderImport {
	const qc = useQueryClient();
	const [copy] = useState(() => BATCH_IMPORT_COPY[batchPickerKind()]);
	const [phase, setPhase] = useState<FolderImportPhase>("idle");
	const [candidates, setCandidates] = useState<Candidate[]>([]);
	const [pendingProbes, setPendingProbes] = useState(0);
	const [truncated, setTruncated] = useState(false);
	const [otherFiles, setOtherFiles] = useState(0);
	const [joinedOwned, setJoinedOwned] = useState(0);
	const joinsOwned = targetCollectionId !== undefined;
	const joinsOwnedRef = useRef(joinsOwned);
	joinsOwnedRef.current = joinsOwned;
	const [progress, setProgress] = useState<BatchProgress>(NO_PROGRESS);
	const [result, setResult] = useState<BatchResult | null>(null);

	// Probing and importing both outlive a render, and both must stop when the
	// sheet goes away rather than keep reading files into a dead component.
	const abortRef = useRef(false);
	const cancelImportRef = useRef(false);
	useEffect(() => {
		abortRef.current = false;
		return () => {
			abortRef.current = true;
		};
	}, []);

	const titlesRef = useRef(existingTitles);
	titlesRef.current = existingTitles;

	const probeAll = useCallback(async (files: Candidate[]) => {
		let remaining = files.length;
		setPendingProbes(remaining);
		for (const candidate of files) {
			if (abortRef.current) return;
			const key = candidateKey(candidate);
			try {
				const { probe, sha256, libraryBook } = await probeScannedFile(candidate.file);
				const file = { sha256, libraryBookId: libraryBook?.id ?? null };
				if (abortRef.current) return;
				setCandidates((current) =>
					applyProbe(current, key, probe, titlesRef.current, file, joinsOwnedRef.current),
				);
			} catch (err) {
				// A probe failure only costs this card its cover and real title; the
				// file can still be imported, and the import reports its own errors.
				log.warn("book-import", `probe failed for ${key}:`, err);
			}
			remaining -= 1;
			setPendingProbes(remaining);
		}
	}, []);

	const start = useCallback(async () => {
		setPhase("scanning");
		setResult(null);
		setProgress(NO_PROGRESS);
		try {
			const scan = await pickBookFolder();
			if (abortRef.current) return;
			if (scan.files.length === 0) {
				toast.warning(copy.nothingFound);
				onClose();
				setPhase("idle");
				return;
			}
			const found = toCandidates(scan.files, titlesRef.current);
			setTruncated(scan.truncated);
			setOtherFiles(scan.otherFiles);
			setCandidates(found);
			setPhase("review");
			probeAll(found);
		} catch (err) {
			setPhase("idle");
			onClose();
			if (!(err instanceof Error)) return;
			const entry = ERROR_TOASTS[err.message];
			if (entry) toast.warning(entry.msg);
			else if (!ALERT_SUPPRESSED.has(err.message)) toast.error(copy.scanFailed);
		}
	}, [copy, onClose, probeAll]);

	const beginImport = useCallback(async () => {
		const selected = candidates.filter((candidate) => candidate.selected).map((c) => c.file);
		// Probes decide what is a duplicate, and both read whole files: importing
		// during them would import duplicates and hold two books in memory.
		if (selected.length === 0 || pendingProbes > 0) return;

		cancelImportRef.current = false;
		setPhase("importing");
		let joinFailures = 0;
		let owned = 0;
		const ownedIds = new Map(
			targetCollectionId ? candidates.map((c) => [c.file.id, c.libraryBookId ?? null]) : [],
		);
		const batch = await runBatchImport({
			files: selected,
			importFile: async (file) => {
				const ownedId = ownedIds.get(file.id) ?? null;
				const bookId = ownedId ?? (await importScannedFile(file)).id;
				if (!targetCollectionId) return;
				if (ownedId) owned += 1;
				// The book is written: a failed join must not count the file as failed.
				try {
					if (targetSlot && selected.length === 1) await fillCollectionSlot(targetSlot, bookId);
					else await appendBooksToCollection(targetCollectionId, [bookId]);
				} catch (err) {
					joinFailures += 1;
					log.warn("book-import", "joining the collection failed:", err);
				}
			},
			onProgress: setProgress,
			isCancelled: () => cancelImportRef.current || abortRef.current,
		});

		// Once per run, not once per book: a folder of forty would otherwise fire
		// forty refetches and forty sync pushes.
		if (batch.imported > 0) {
			qc.invalidateQueries({ queryKey: bookKeys.all });
			qc.invalidateQueries({ queryKey: bookKeys.covers });
			if (targetCollectionId) qc.invalidateQueries({ queryKey: collectionKeys.all });
			scheduleSyncPush();
		}
		if (joinFailures > 0) {
			toast.error(
				`${joinFailures} ${joinFailures === 1 ? "book" : "books"} couldn't be added to the collection`,
			);
		}

		if (abortRef.current) return;
		setJoinedOwned(owned);
		setResult(batch);
		setPhase("done");
	}, [candidates, pendingProbes, qc, targetCollectionId, targetSlot]);

	const cancelImport = useCallback(() => {
		cancelImportRef.current = true;
	}, []);

	const close = useCallback(() => {
		abortRef.current = true;
		onClose();
	}, [onClose]);

	const duplicates = useMemo(
		() => duplicatesOf(candidates, existingTitles),
		[candidates, existingTitles],
	);

	return {
		phase,
		copy,
		candidates,
		formats: useMemo(() => formatCounts(candidates), [candidates]),
		selectedCount: candidates.filter((candidate) => candidate.selected).length,
		pendingProbes,
		truncated,
		otherFiles,
		progress,
		result,
		joinedOwned,
		duplicates,
		twins: useMemo(() => twinFileKeys(candidates), [candidates]),
		start,
		toggle: useCallback((key: string) => setCandidates((c) => toggleCandidate(c, key)), []),
		selectAll: useCallback(
			(selected: boolean, format?: BookFileFormat) =>
				setCandidates((c) => setSelection(c, selected, titlesRef.current, format, joinsOwned)),
			[joinsOwned],
		),
		beginImport,
		cancelImport,
		close,
	};
}

/** Normalised titles of everything already in the library, for duplicate checks. */
export function toExistingTitles(books: { title: string }[]): ReadonlySet<string> {
	return new Set(books.map((book) => normalizeTitle(book.title)));
}
