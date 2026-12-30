import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/toast";
import { useImportStaging } from "@/contexts/import-staging-context";
import { NO_PROGRESS, type SequentialProgress } from "@/services/batch/run-sequential";
import { watchFolder } from "@/services/connectors/folder-watch";
import {
	type CollectionShape,
	importRemoteFiles,
	listAllFiles,
	type RemoteImportResult,
	stageStorageFile,
	storageSourceFor,
} from "@/services/connectors/storage-import";
import {
	naturalOrder,
	type StorageEntry,
	type StorageFile,
	type StorageSource,
	sourceIdentityOf,
} from "@/services/connectors/storage-source";
import { bookKeys, collectionKeys } from "@/services/db/hooks/query-keys";
import { getBookIdsBySource } from "@/services/db/queries/books";
import { getCollectionBookIds, type ImportSlot } from "@/services/db/queries/collections";
import { scheduleSyncPush } from "@/services/sync";
import { log } from "@/utils/log";
import { redactLocator } from "@/utils/redact";
import { importErrorMessage } from "../import-errors";
import { summaryText } from "./import-result";
import { isWatched, updateRunState, useRunState } from "./import-runs";
import type { ImportRequest, ImportSettings } from "./import-sheet";

/** `isSearch`: a search's results, which no collection remembers as a folder. */
export type Crumb = { location: string; title: string; isSearch?: boolean };

export type ImportRun = {
	progress: SequentialProgress;
	/** The whole run's share done, 0..100: files done plus the current one's part. Never goes back. */
	percent: number;
	cancel: () => void;
};

/** The run's share done: a file that ends short of 100 (a copy, a stream) moves it on all the same. */
export function runPercent(progress: SequentialProgress, filePct: number): number {
	if (progress.total === 0) return 0;
	// A file of unknown length reports NaN, which Math.max would then keep for the whole run.
	const part = Number.isFinite(filePct) ? Math.min(Math.max(filePct, 0), 100) : 0;
	const done = Math.min(progress.done + part / 100, progress.total);
	return (done / progress.total) * 100;
}

function advance(run: ImportRun, progress: SequentialProgress, filePct: number): ImportRun {
	return {
		...run,
		progress,
		percent: Math.max(run.percent, runPercent(progress, filePct)),
	};
}

/** `joined`: the run added its files to the collection the browser was opened from. */
export type ImportSummary = RemoteImportResult & { total: number; joined?: boolean };

function errorCode(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Only the code: a message of an unknown error may still carry an address. */
function logFailure(what: string, err: unknown) {
	log.warn("storage", what, redactLocator(errorCode(err)).slice(0, 120));
}

/** Name-sorted sources sort each page alone, so a further page is merged back into name order. */
function mergePage(
	prev: StorageEntry[],
	next: StorageEntry[],
	sortsByName: boolean,
): StorageEntry[] {
	const seen = new Set(prev.map((e) => e.key));
	const merged = [...prev, ...next.filter((e) => !seen.has(e.key))];
	if (!sortsByName) return merged;
	const byName = (a: StorageEntry, b: StorageEntry) => naturalOrder(a.name, b.name);
	return [
		...merged.filter((e) => e.kind === "folder").sort(byName),
		...merged.filter((e) => e.kind === "file").sort(byName),
	];
}

/** A run that ended with no browser open to show it says how it ended, so a stop is never silent. */
function announce(summary: ImportSummary) {
	const { title, line, tone } = summaryText(summary);
	const clean = tone === "done" && summary.failures.length === 0 && !summary.cancelled;
	(clean ? toast.success : toast.warning)(`${title}. ${line}`);
}

/** The last folder per connection, so the browser comes back there after an import's Add book page. */
const lastTrails = new Map<string, Crumb[]>();

/** The remembered trail when it starts at this root; a search is not kept. */
function keptTrail(connectionId: string, root: Crumb): Crumb[] {
	const kept = lastTrails.get(connectionId)?.filter((crumb) => !crumb.isSearch);
	return kept?.length && kept[0].location === root.location ? [root, ...kept.slice(1)] : [root];
}

/**
 * Where the browser is: its trail of folders or feeds, the entries of the
 * current one, the picked files and the import that runs. The trail stays in
 * memory, never in the route, so a catalog address never lands in history.
 * With `intoCollectionId` every import joins that collection, and only its own
 * books count as already there. A single file takes `intoSlot`, the empty place
 * the import was started from.
 */
export function useStorageBrowser(
	connectionId: string,
	connectionLabel: string,
	intoCollectionId?: string,
	intoSlot?: ImportSlot,
) {
	const qc = useQueryClient();
	const { stage } = useImportStaging();
	const [source, setSource] = useState<StorageSource | null>(null);
	const [trail, setTrail] = useState<Crumb[]>([]);
	const [entries, setEntries] = useState<StorageEntry[]>([]);
	const [cursor, setCursor] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [picked, setPicked] = useState<Map<string, StorageFile>>(new Map());
	/** Every file of the open folder, once select-all listed them past the loaded pages. */
	const [folderFiles, setFolderFiles] = useState<StorageFile[] | null>(null);
	const [pickingAll, setPickingAll] = useState(false);
	const rangeAnchor = useRef<string | null>(null);
	/** Counts folder changes, so a select-all listing that ends in another folder is dropped. */
	const folderVisit = useRef(0);
	const [inLibrary, setInLibrary] = useState<Set<string>>(new Set());
	const { run, summary } = useRunState(connectionId);
	const listing = useRef(0);
	const [opening, setOpening] = useState(0);
	/** A listing or a one-file stage, which only this page can use: leaving stops it. A batch runs on. */
	const pageRun = useRef<AbortController | null>(null);
	const [request, setRequest] = useState<ImportRequest | null>(null);

	useEffect(() => () => pageRun.current?.abort(), []);

	const setRun = useCallback(
		(next: (run: ImportRun | null) => ImportRun | null) =>
			updateRunState(connectionId, (state) => ({ ...state, run: next(state.run) })),
		[connectionId],
	);
	const setSummary = useCallback(
		(next: ImportSummary | null) =>
			updateRunState(connectionId, (state) => ({ ...state, summary: next })),
		[connectionId],
	);

	const refreshLibrary = useCallback(async () => {
		const known = await getBookIdsBySource(connectionId);
		const members = intoCollectionId ? new Set(await getCollectionBookIds(intoCollectionId)) : null;
		const now = new Set(
			[...known]
				.filter(([, bookId]) => !members || members.has(bookId))
				.map(([path]) => sourceIdentityOf(path)),
		);
		setInLibrary(now);
		// A pick that landed meanwhile (another device, a run that ran on) would import twice.
		setPicked((prev) => {
			const kept = [...prev].filter(([, f]) => !now.has(sourceIdentityOf(f.sourcePath)));
			return kept.length === prev.size ? prev : new Map(kept);
		});
	}, [connectionId, intoCollectionId]);

	// A run started by an earlier visit refreshes that visit's state, not this one's.
	const hadRun = useRef(run !== null);
	useEffect(() => {
		if (hadRun.current && !run) void refreshLibrary();
		hadRun.current = run !== null;
	}, [run, refreshLibrary]);

	const load = useCallback(
		async (
			src: StorageSource,
			crumb: Crumb,
			from: string | null,
			onGone?: () => void,
		): Promise<void> => {
			const ticket = ++listing.current;
			setLoading(true);
			setError(null);
			try {
				const page = await src.list(crumb.location, from);
				if (ticket !== listing.current) return;
				if (onGone && page.entries.length === 0) return onGone();
				setEntries((prev) =>
					from ? mergePage(prev, page.entries, src.sortsByName) : page.entries,
				);
				setCursor(page.cursor);
			} catch (err) {
				if (ticket !== listing.current) return;
				if (onGone && err instanceof Error && err.message === "SOURCE_NOT_FOUND") return onGone();
				logFailure("list failed", err);
				setError(importErrorMessage(err));
				// A failed next page keeps its cursor, so Load more tries it again.
				if (!from) {
					setEntries([]);
					setCursor(null);
				}
			} finally {
				if (ticket === listing.current) setLoading(false);
			}
		},
		[],
	);

	useEffect(() => {
		let alive = true;
		setError(null);
		setLoading(true);
		setSource(null);
		setTrail([]);
		setEntries([]);
		setPicked(new Map());
		storageSourceFor(connectionId)
			.then((src) => {
				if (!alive) return;
				const root = { location: src.root, title: connectionLabel };
				const start = keptTrail(connectionId, root);
				setSource(src);
				setTrail(start);
				// A remembered folder that is gone or empty now opens the root instead.
				const backToRoot = () => {
					if (!alive) return;
					lastTrails.delete(connectionId);
					setTrail([root]);
					void load(src, root, null);
				};
				void load(src, start[start.length - 1], null, start.length > 1 ? backToRoot : undefined);
			})
			.catch((err) => {
				if (!alive) return;
				logFailure("open failed", err);
				setError(importErrorMessage(err));
				setLoading(false);
			});
		void refreshLibrary();
		return () => {
			alive = false;
		};
	}, [connectionId, connectionLabel, load, refreshLibrary, opening]);

	const goTo = (next: Crumb[]) => {
		if (!source || run) return;
		lastTrails.set(connectionId, next);
		setTrail(next);
		setEntries([]);
		setCursor(null);
		setPicked(new Map());
		setFolderFiles(null);
		rangeAnchor.current = null;
		folderVisit.current++;
		setSummary(null);
		void load(source, next[next.length - 1], null);
	};

	const open = (crumb: Crumb) => goTo([...trail, crumb]);
	const goUpTo = (index: number) => goTo(trail.slice(0, index + 1));

	const search = async (query: string) => {
		if (!source || !query.trim()) return;
		try {
			const location = await source.searchLocation(query.trim());
			if (!location) {
				toast.warning("This catalog has no search");
				return;
			}
			goTo([...trail.slice(0, 1), { location, title: `Search: ${query.trim()}`, isSearch: true }]);
		} catch (err) {
			logFailure("search failed", err);
			toast.warning(importErrorMessage(err));
		}
	};

	const loadMore = () => {
		if (source && cursor && !loading) void load(source, trail[trail.length - 1], cursor);
	};

	const pickable = (file: StorageFile) =>
		!file.unavailable && !inLibrary.has(sourceIdentityOf(file.sourcePath));
	const loadedFiles = entries.filter((e): e is StorageFile => e.kind === "file");

	/** `extend` (shift-click) sets the loaded rows from the last one clicked to this one as that one is. */
	const toggle = (file: StorageFile, extend = false) => {
		if (!pickable(file)) return;
		const anchor = rangeAnchor.current;
		rangeAnchor.current = file.key;
		const from = anchor ? loadedFiles.findIndex((f) => f.key === anchor) : -1;
		const to = loadedFiles.findIndex((f) => f.key === file.key);
		setPicked((prev) => {
			const next = new Map(prev);
			if (extend && from >= 0 && to >= 0 && from !== to) {
				const pick = prev.has(loadedFiles[from].key);
				for (const row of loadedFiles.slice(Math.min(from, to), Math.max(from, to) + 1)) {
					if (!pickable(row)) continue;
					if (pick) next.set(row.key, row);
					else next.delete(row.key);
				}
			} else if (next.has(file.key)) next.delete(file.key);
			else next.set(file.key, file);
			return next;
		});
	};

	const knownFiles = folderFiles ?? (cursor === null ? loadedFiles : null);
	const pickableCount = knownFiles?.filter(pickable).length ?? null;
	const allPicked = pickableCount !== null && pickableCount > 0 && picked.size >= pickableCount;

	/** Picks every importable file of the folder, listing the pages not loaded yet; with all picked, unpicks all. */
	const togglePickAll = async () => {
		if (!source || run || pickingAll) return;
		if (allPicked) {
			setPicked(new Map());
			return;
		}
		let all = knownFiles;
		if (!all) {
			const visit = folderVisit.current;
			setPickingAll(true);
			try {
				all = await listAllFiles(source, trail[trail.length - 1].location);
			} catch (err) {
				logFailure("list failed", err);
				toast.warning(importErrorMessage(err));
				return;
			} finally {
				setPickingAll(false);
			}
			if (visit !== folderVisit.current) return;
			setFolderFiles(all);
		}
		setPicked(new Map(all.filter(pickable).map((f) => [f.key, f])));
	};

	/** The picked files in the folder's order. */
	const pickedFiles = (() => {
		const order = folderFiles ?? loadedFiles;
		const listed = order.filter((f) => picked.has(f.key));
		return listed.length === picked.size ? listed : [...picked.values()];
	})();

	const afterImport = () => {
		qc.invalidateQueries({ queryKey: bookKeys.all });
		qc.invalidateQueries({ queryKey: bookKeys.covers });
		qc.invalidateQueries({ queryKey: collectionKeys.all });
		scheduleSyncPush();
		void refreshLibrary();
	};

	const endRun = (controller: AbortController) => {
		if (pageRun.current === controller) pageRun.current = null;
		setRun(() => null);
	};

	const startRun = ({ outlivesPage }: { outlivesPage: boolean }) => {
		const controller = new AbortController();
		if (!outlivesPage) pageRun.current = controller;
		setSummary(null);
		setRun(() => ({ progress: NO_PROGRESS, percent: 0, cancel: () => controller.abort() }));
		return controller;
	};

	/** The picked files, for the import sheet. */
	const askPicked = () => {
		if (!source || run) return;
		const files = pickedFiles;
		if (files.length === 0) return;
		const here = trail[trail.length - 1];
		setRequest({
			scope: "picked",
			files,
			defaultName: here?.title || connectionLabel,
			folderPath: null,
		});
	};

	/** Every file of the current folder or feed, listed first so the sheet can count and size them. */
	const askFolder = async () => {
		if (!source || run) return;
		const here = trail[trail.length - 1];
		const controller = startRun({ outlivesPage: false });
		let files: StorageFile[];
		try {
			files = await listAllFiles(source, here.location);
		} catch (err) {
			logFailure("list failed", err);
			toast.warning(importErrorMessage(err));
			return;
		} finally {
			endRun(controller);
		}
		if (controller.signal.aborted) return;
		if (intoCollectionId) {
			const listed = files.length;
			files = files.filter((file) => !inLibrary.has(sourceIdentityOf(file.sourcePath)));
			if (listed > 0 && files.length === 0) {
				toast.info("Every book in this folder is in this collection already");
				return;
			}
		}
		if (files.length === 0) {
			toast.info("No books in this folder to import");
			return;
		}
		setRequest({
			scope: "folder",
			files,
			defaultName: here.title || connectionLabel,
			folderPath: here.isSearch ? null : source.folderPath(here.location),
		});
	};

	const confirmImport = async (settings: ImportSettings) => {
		const asked = request;
		setRequest(null);
		if (!source || run || !asked) return;
		const { files } = asked;
		if (intoCollectionId) {
			await importBatch(files, settings, { intoCollectionId, intoSlot }, {}, null);
			return;
		}
		// One loose file goes to the Add-book page like a picked one, to check its details there.
		if (files.length === 1 && settings.kind === "none") {
			await stageOne(files[0], settings);
			return;
		}
		const shape: CollectionShape = {
			series: settings.kind === "series",
			display: settings.display,
		};
		const collectionName = settings.kind === "none" ? undefined : settings.name;
		const result = await importBatch(files, settings, { collectionName }, shape, asked.folderPath);
		// A watch checks the folder at once, which would bring back a cancelled run's files.
		const finished = result && !result.cancelled && result.collectionId;
		if (finished && settings.watch && collectionName && asked.folderPath) {
			try {
				await watchFolder(
					{ connectorId: source.connectorId, path: asked.folderPath },
					collectionName,
					shape,
				);
			} catch (err) {
				logFailure("watch failed", err);
				toast.warning("Imported, but the folder couldn't be watched. Try again in its collection.");
			}
		}
	};

	const stageOne = async (file: StorageFile, settings: ImportSettings) => {
		if (!source) return;
		const controller = startRun({ outlivesPage: false });
		const one = { done: 0, total: 1, current: file.name };
		setRun((r) => r && advance(r, one, 0));
		try {
			const staged = await stageStorageFile(source, file, settings.mode, {
				signal: controller.signal,
				onProgress: (pct) => setRun((r) => r && advance(r, one, pct)),
			});
			setPicked(new Map());
			stage(staged);
		} catch (err) {
			if (!controller.signal.aborted && errorCode(err) !== "CANCELLED") {
				logFailure("import failed", err);
				toast.warning(importErrorMessage(err));
			}
		} finally {
			endRun(controller);
		}
	};

	const importBatch = async (
		files: StorageFile[],
		settings: ImportSettings,
		target: { collectionName?: string; intoCollectionId?: string; intoSlot?: ImportSlot },
		collectionShape: CollectionShape,
		folderPath: string | null,
	): Promise<RemoteImportResult | null> => {
		if (!source) return null;
		const controller = startRun({ outlivesPage: true });
		try {
			const result = await importRemoteFiles({
				source,
				files,
				...target,
				collectionShape,
				folderPath,
				mode: settings.mode,
				describeError: (err) => {
					logFailure("import failed", err);
					return importErrorMessage(err);
				},
				signal: controller.signal,
				onProgress: (progress) => setRun((r) => r && advance(r, progress, 0)),
				onFileProgress: (pct) => setRun((r) => r && advance(r, r.progress, pct)),
			});
			const ended = { ...result, total: files.length, joined: !!target.intoCollectionId };
			setSummary(ended);
			if (!isWatched(connectionId)) announce(ended);
			setPicked(new Map());
			return result;
		} catch (err) {
			logFailure("batch failed", err);
			toast.warning(importErrorMessage(err));
			return null;
		} finally {
			endRun(controller);
			afterImport();
		}
	};

	const here = trail[trail.length - 1];
	return {
		source,
		trail,
		/** The open folder's place, when a collection can watch it. */
		folderPath: source && here && !here.isSearch ? source.folderPath(here.location) : null,
		entries,
		hasMore: cursor !== null,
		loading,
		error,
		picked,
		pickedFiles,
		/** Select-all's box: checked, mixed (some picked) or empty. */
		pickAll: allPicked ? ("all" as const) : picked.size > 0 ? ("some" as const) : ("none" as const),
		pickingAll,
		/** False when the folder is known to hold nothing left to pick. */
		canPickAll: pickableCount !== 0,
		togglePickAll: () => void togglePickAll(),
		inLibrary,
		run,
		summary,
		request,
		cancelImport: () => setRequest(null),
		confirmImport: (settings: ImportSettings) => void confirmImport(settings),
		dismissSummary: () => setSummary(null),
		open,
		goUpTo,
		search,
		loadMore,
		toggle,
		retry: () =>
			source && trail.length > 0
				? void load(source, trail[trail.length - 1], null)
				: setOpening((n) => n + 1),
		askPicked,
		askFolder: () => void askFolder(),
	};
}
