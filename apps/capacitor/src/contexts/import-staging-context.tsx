import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter, useRouterState } from "@tanstack/react-router";
import type React from "react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { toast } from "../components/toast";
import {
	type BookEditValues,
	clampToFieldLimits,
	editValuesToPatch,
} from "../pages/library/book-edit-form";
import {
	commitStagedImport,
	type ImportSeriesChoice,
	type StagedImport,
} from "../services/book-import";
import {
	attachImportToPageBook,
	findCopyForImport,
	findPageBookForImport,
} from "../services/book-import/page-book-link";
import {
	findUpgradeTarget,
	type UpgradeTarget,
	upgradeFromReimport,
} from "../services/book-upgrade";
import { bookKeys, collectionKeys } from "../services/db/hooks/query-keys";
import {
	appendBooksToCollection,
	fillCollectionSlot,
	type ImportSlot,
} from "../services/db/queries/collections";
import { setBookCustomCover } from "../services/db/queries/covers";
import type { Book } from "../services/db/schema";
import { scheduleSyncPush } from "../services/sync";
import { log } from "../utils/log";

type ImportStaging = {
	/** Queue a parsed book for confirmation. Nothing is written until the reader
	 *  confirms it. */
	stage: (staged: StagedImport) => void;
};

/**
 * Where in its target collection a book goes: an empty place, the end, or
 * nowhere because the reader sent it to another series. The place the import
 * was started from unless said otherwise.
 */
export type ImportPlace = ImportSlot | "end" | "elsewhere";

/** What the Add book page shows and does for the head of the queue. */
export type ImportQueue = {
	current: StagedImport | null;
	/** 1-based place of `current` among the imports since the queue was last empty. */
	position: number;
	total: number;
	initial: BookEditValues | null;
	isCheckingAttach: boolean;
	attachCandidate: Book | null;
	attachHint: string | null;
	/** Set when the picked file is already a book here: saving adds a second copy. */
	copyHint: string | null;
	isCommitting: boolean;
	isAttaching: boolean;
	isBusy: boolean;
	/** `series` only when the reader changed the series row. */
	/** `cover` is a picture the reader picked on the confirm, stored as the book's own cover. */
	commit: (
		values: BookEditValues,
		series?: ImportSeriesChoice,
		cover?: string | null,
		place?: ImportPlace,
	) => void;
	attach: () => void;
	/** Drops the head; a queued import still gets its turn. */
	discard: () => void;
	discardAll: () => void;
};

export const IMPORT_PATH = "/tabs/library/import";

const ImportStagingContext = createContext<ImportStaging | null>(null);
const ImportQueueContext = createContext<ImportQueue | null>(null);

/**
 * Holds parsed-but-unwritten imports while the reader confirms them.
 *
 * Mounted at the router root rather than in the library page for two reasons:
 * a share received while the app was closed parses before any page exists, and
 * imports also start from Explore. A queue owned by the library page would miss both.
 *
 * A queue rather than a single slot: two imports can land close together (a
 * share arriving while a file is still parsing), and dropping one silently
 * would lose a book the reader asked for.
 */
export const ImportStagingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
	const [queue, setQueue] = useState<StagedImport[]>([]);
	const [handled, setHandled] = useState(0);
	const current = queue[0] ?? null;
	const qc = useQueryClient();
	const router = useRouter();

	const dropEntry = useCallback((staged: StagedImport) => {
		// By identity, not position: another import may have queued behind this
		// one while it was being written.
		setQueue((q) => q.filter((entry) => entry !== staged));
		setHandled((n) => n + 1);
		staged.cleanup?.();
	}, []);

	// After the book is written, a failure here must not fail the import: the
	// entry would stay queued and a retry would write the book a second time.
	const joinTarget = async (
		staged: StagedImport,
		book: Book,
		place: ImportPlace = staged.targetSlot ?? "end",
	): Promise<boolean | null> => {
		if (!staged.targetCollectionId || place === "elsewhere") return null;
		try {
			if (place === "end") await appendBooksToCollection(staged.targetCollectionId, [book.id]);
			else await fillCollectionSlot(place, book.id);
		} catch (error) {
			log.warn("book-import", "joining the collection failed:", error);
			return false;
		}
		qc.invalidateQueries({ queryKey: collectionKeys.all });
		scheduleSyncPush();
		return true;
	};

	const commit = useMutation({
		mutationFn: async ({
			staged,
			values,
			series,
			cover,
			place,
		}: {
			staged: StagedImport;
			values: BookEditValues;
			series?: ImportSeriesChoice;
			cover?: string | null;
			place?: ImportPlace;
		}) => {
			const book = await commitStagedImport(staged, editValuesToPatch(values), series, (title) =>
				toast.warning(`Added "${title}", but its file couldn't be kept.`),
			);
			if (cover) {
				await setBookCustomCover(book.id, cover).catch((error) => {
					log.warn("book-import", "cover failed:", error);
					toast.warning(`Added "${book.title}", but not the cover you picked`);
				});
			}
			return { book, joined: await joinTarget(staged, book, place) };
		},
		onSuccess: ({ book, joined }, { staged }) => {
			// The import only counts as done here, not when parsing finished.
			qc.invalidateQueries({ queryKey: bookKeys.all });
			qc.invalidateQueries({ queryKey: bookKeys.covers });
			scheduleSyncPush();
			dropEntry(staged);
			if (joined === false) toast.error(`Added "${book.title}", but not to the collection`);
			else toast.success(`Added "${book.title}"`);
		},
		onError: (error) => {
			log.warn("book-import", "commit failed:", error);
			toast.error("Couldn't save this book");
		},
	});

	// Keyed to the import it was found for: when the queue advances, the render
	// before the lookup effect reruns must not pair the next file with this
	// book. Until the lookup settles the page shows "checking" and saving is
	// off, since a save meanwhile would create the duplicate the offer prevents.
	const [lookup, setLookup] = useState<{
		staged: StagedImport;
		target: LookupTarget | null;
	} | null>(null);
	// A synced page book without its file takes the file it was made from at once: there is
	// nothing to choose, so no offer shows. A failed link falls back to the offer.
	const link = useMutation({
		mutationFn: async ({ staged, target }: { staged: StagedImport; target: PageBookTarget }) => {
			const outcome = await attachImportToPageBook(target.book, staged);
			if (outcome !== "attached") return outcome;
			if ((await joinTarget(staged, target.book)) === false) {
				toast.error(`"${target.book.title}" couldn't be added to the collection`);
			}
			return outcome;
		},
		onSuccess: (outcome, { staged, target }) => {
			if (outcome !== "attached") {
				// The book took another file or went away meanwhile: this import is a book of its own.
				setLookup({ staged, target: null });
				return;
			}
			qc.invalidateQueries({ queryKey: bookKeys.all, exact: true });
			qc.invalidateQueries({ queryKey: bookKeys.detail(target.book.id), exact: true });
			dropEntry(staged);
			toast.success(`Attached to "${target.book.title}"`);
		},
		onError: (error, { staged, target }) => {
			log.warn("book-import", "page book link failed:", error);
			setLookup({ staged, target });
		},
	});
	const { mutate: linkPageBook } = link;
	// The file is a book here already: the collection takes that book, not a second copy.
	const joinOwned = useMutation({
		mutationFn: async ({ staged, book }: { staged: StagedImport; book: Book }) => {
			if ((await joinTarget(staged, book)) !== true) throw new Error("join failed");
		},
		onSuccess: (_, { staged, book }) => {
			dropEntry(staged);
			toast.success(`"${book.title}" is in your library already. Added to the collection`);
		},
		onError: (_, { staged, book }) => setLookup({ staged, target: { kind: "copy", book } }),
	});
	const { mutate: joinOwnedBook } = joinOwned;
	useEffect(() => {
		if (!current) return;
		let stale = false;
		findLibraryMatch(current).then(
			(target) => {
				if (stale) return;
				if (target?.kind === "page-book") linkPageBook({ staged: current, target });
				else if (target?.kind === "copy" && current.targetCollectionId)
					joinOwnedBook({ staged: current, book: target.book });
				else setLookup({ staged: current, target });
			},
			(error) => {
				log.warn("book-import", "attach lookup failed:", error);
				if (!stale) setLookup({ staged: current, target: null });
			},
		);
		return () => {
			stale = true;
		};
	}, [current, linkPageBook, joinOwnedBook]);
	const isCheckingAttach = !!current && lookup?.staged !== current;
	const found = isCheckingAttach ? null : (lookup?.target ?? null);
	const attachTarget = found?.kind === "copy" ? null : found;
	const copyOf = found?.kind === "copy" ? found.book : null;
	const attachCandidate = attachTarget?.book ?? null;

	const attach = useMutation({
		mutationFn: async ({ staged, target }: { staged: StagedImport; target: AttachTarget }) => {
			const result =
				target.kind === "page-book"
					? await attachPageBookImport(target.book, staged)
					: await upgradeFromReimport(target, staged.payload, { stored: staged.stored });
			if (result.outcome !== "upgraded") throw new Error(`attach ${result.outcome}`);
			if ((await joinTarget(staged, target.book)) === false) {
				toast.error(`"${target.book.title}" couldn't be added to the collection`);
			}
			return result;
		},
		onSuccess: ({ fileCopyFailed }, { staged, target: { book } }) => {
			// Exact keys: the book's content is unchanged and its anchors are already
			// patched, so the open reader must not re-read the whole text.
			qc.invalidateQueries({ queryKey: bookKeys.all, exact: true });
			qc.invalidateQueries({ queryKey: bookKeys.detail(book.id), exact: true });
			dropEntry(staged);
			if (fileCopyFailed) {
				toast.error(`Attached to "${book.title}", but the file couldn't be kept`);
			} else {
				toast.success(`Attached to "${book.title}"`);
			}
		},
		onError: (error) => {
			log.warn("book-import", "attach failed:", error);
			toast.error("Couldn't attach this file");
		},
	});

	const isBusy = commit.isPending || attach.isPending || link.isPending || joinOwned.isPending;

	// The mutations keep their variables, and those hold the whole book text
	// plus the original file bytes. Resetting once the queue drains releases them.
	const { reset: resetCommit } = commit;
	const { reset: resetAttach } = attach;
	const { reset: resetLink } = link;
	const { reset: resetJoinOwned } = joinOwned;
	useEffect(() => {
		if (queue.length === 0) {
			resetCommit();
			resetAttach();
			resetLink();
			resetJoinOwned();
			setHandled(0);
		}
	}, [queue.length, resetCommit, resetAttach, resetLink, resetJoinOwned]);

	const discard = useCallback(() => {
		if (current) dropEntry(current);
	}, [current, dropEntry]);

	const discardAll = useCallback(() => {
		setQueue((q) => {
			for (const entry of q) entry.cleanup?.();
			return [];
		});
	}, []);

	// The confirm step is a page, so a new import takes the reader there from
	// wherever they are, the reader included: leaving it saves the position on
	// unmount as any other navigation does.
	// Keyed on the path too: a blocker (unsaved edits) can refuse the first
	// redirect, and the next navigation must still bring the queue up.
	const hasQueue = current !== null;
	const pathname = useRouterState({ select: (s) => s.location.pathname });
	useEffect(() => {
		if (hasQueue && pathname !== IMPORT_PATH) {
			void router.navigate({ to: IMPORT_PATH });
		}
	}, [hasQueue, pathname, router]);

	const value = useMemo<ImportStaging>(
		() => ({ stage: (staged) => setQueue((q) => [...q, staged]) }),
		[],
	);

	// Seeded from the parse, so the reader corrects what the parser guessed
	// rather than filling in a blank form. Clamped because the seed is file
	// metadata: an EPUB can carry a megabyte-long title, and the form's
	// maxLength only bounds what the reader types, not what it starts with.
	const initial = useMemo<BookEditValues | null>(
		() =>
			current
				? clampToFieldLimits({
						title: current.payload.title,
						author: current.payload.author ?? null,
						description: current.payload.description ?? null,
						// Same precedence the commit step applies without a confirm step,
						// so the seed is what would be stored either way. The form's
						// value wins outright there, so a null seed would discard the
						// file's own dc:language and leave every lookup on the default
						// chain.
						language: current.extras.language ?? current.payload.language ?? null,
						status: null,
						rating: null,
						review: null,
						tags: [],
						hideFromProfile: false,
					})
				: null,
		[current],
	);

	const queueValue: ImportQueue = {
		current,
		position: handled + 1,
		total: handled + queue.length,
		initial,
		isCheckingAttach,
		attachCandidate,
		attachHint:
			current && attachCandidate ? attachHint(attachCandidate.title, current.payload) : null,
		copyHint: copyOf
			? `Already in your library as "${copyOf.title}". Saving adds a second copy.`
			: null,
		isCommitting: commit.isPending,
		isAttaching: attach.isPending,
		isBusy,
		commit: (values, series, cover, place) => {
			if (current) commit.mutate({ staged: current, values, series, cover, place });
		},
		attach: () => {
			if (current && attachTarget) attach.mutate({ staged: current, target: attachTarget });
		},
		discard,
		discardAll,
	};

	return (
		<ImportStagingContext.Provider value={value}>
			<ImportQueueContext.Provider value={queueValue}>{children}</ImportQueueContext.Provider>
		</ImportStagingContext.Provider>
	);
};

type PageBookTarget = { kind: "page-book"; book: Book };
type AttachTarget = (UpgradeTarget & { kind?: undefined }) | PageBookTarget;
/** A book that already has this very file: nothing to attach, only a copy to warn about. */
type CopyTarget = { kind: "copy"; book: Book };
type LookupTarget = AttachTarget | CopyTarget;

/** What the picked file already is here: a page book's file by its fingerprint, a copy of a book, or an EPUB by its text. */
async function findLibraryMatch(staged: StagedImport): Promise<LookupTarget | null> {
	const pageBook = await findPageBookForImport(staged);
	if (pageBook) return { kind: "page-book", book: pageBook };
	const copy = await findCopyForImport(staged);
	if (copy) return { kind: "copy", book: copy };
	return findUpgradeTarget(staged.payload);
}

async function attachPageBookImport(book: Book, staged: StagedImport) {
	const outcome = await attachImportToPageBook(book, staged);
	return { outcome: outcome === "attached" ? "upgraded" : outcome, fileCopyFailed: false };
}

function attachHint(title: string, payload: StagedImport["payload"]): string {
	if (payload.pageCount) {
		return `Already in your library as "${title}"; attach this file to open its pages at your place.`;
	}
	const gain = payload.images?.length
		? "add its images and keep your progress"
		: "keep your progress instead of adding a copy";
	return `Already in your library as "${title}"; attach this file to ${gain}.`;
}

export function useImportStaging(): ImportStaging {
	const context = useContext(ImportStagingContext);
	if (!context) throw new Error("useImportStaging must be used within ImportStagingProvider");
	return context;
}

export function useImportQueue(): ImportQueue {
	const context = useContext(ImportQueueContext);
	if (!context) throw new Error("useImportQueue must be used within ImportStagingProvider");
	return context;
}
