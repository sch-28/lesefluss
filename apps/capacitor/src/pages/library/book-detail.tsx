import { displayHostname } from "@lesefluss/book-import";
import {
	bookPace,
	isFinished as isBookFinished,
	isSyncEligible,
	parseBookTags,
	wordPos,
} from "@lesefluss/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
	BookCheck,
	BookOpen,
	BookX,
	Cpu,
	Image as ImageIcon,
	MoreHorizontal,
	Pencil,
	Plus,
	Users,
} from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Card } from "@/components/card";
import { formatSeriesNumber } from "../../components/collections/series-numbering";
import { DeviceBadge } from "../../components/device-sync";
import { ReservedCard } from "../../components/reserved-card";
import { ShareCardSheet } from "../../components/share-card/share-card-sheet";
import { useBookSync } from "../../contexts/book-sync-context";
import { useBookDeviceState } from "../../contexts/device-library-context";
import { useSyncContext } from "../../contexts/sync-context";
import { useBookChapters } from "../../hooks/use-book-chapters";
import { useBookDeviceActions } from "../../hooks/use-book-device-actions";
import { externalSourceUrl, getCatalogBook, getCoverUrl } from "../../services/catalog/client";
import { catalogKeys } from "../../services/catalog/query-keys";
import { queryHooks } from "../../services/db/hooks";
import { bookKeys, syncKeys } from "../../services/db/hooks/query-keys";
import { useCloudStorage, useSyncedFiles } from "../../services/db/hooks/use-cloud-storage";
import { queries } from "../../services/db/queries";
import { hasWords, isPageBook } from "../../services/page-books";
import { usePdfPages } from "../../services/page-maps/use-pdf-pages";
import { finishedCardData } from "../../services/share-card/card-data";
import { summariseBookReading } from "../../services/stats/book-summary";
import { SYNC_ENABLED } from "../../services/sync";
import { getServerContentIds } from "../../services/sync/server-content-cache";
import { IS_WEB } from "../../utils/platform";
import { bookPageCount } from "../../utils/reading-time";
import { DetailShell } from "../_shared/detail-shell";
import { writeOutsidePosition } from "../reader/position-write";
import { useBookActions } from "./book-actions/use-book-actions";
import {
	BookBuddyRead,
	BUDDY_READ_BLOCKER_TEXT,
	buddyReadBlockerFor,
	pageBuddyReadNote,
	StartBuddyReadSheet,
	useBookBuddyRead,
} from "./book-buddy-read";
import { BookChapters } from "./book-chapters";
import { bookCollectionLinks, CollectionLink, SHOWN_LINKS } from "./book-collection-links";
import { BookDangerZone } from "./book-danger-zone";
import { BookFileCard } from "./book-file-card";
import { BookHighlights } from "./book-highlights";
import { BookImportReport } from "./book-import-report";
import { BookJourney } from "./book-journey";
import { RatingFact, StatusFact, showsRatingFact } from "./book-quick-edits";
import { BookSessions } from "./book-sessions";
import { BookShares } from "./book-shares";
import { BookStatsCard } from "./book-stats-card";
import { BookUpgradeCard } from "./book-upgrade-card";
import { pagesFact } from "./card-fields";
import { CopyPlaceRow } from "./copy-place-row";
import { FileLocationRow } from "./file-location-row";
import { FileSyncRow } from "./file-sync-row";
import { KeepOfflineRow } from "./keep-offline-row";
import { openReaderLabel } from "./open-reader-label";
import { GoalCard } from "./reading-goal/goal-card";
import { isReadFromStorage, StorageReadNote, useStorageReadBlocker } from "./storage-read-note";
import TransferModal from "./transfer-modal";
import { useBookDetailReady } from "./use-book-detail-ready";
import { useAuthorSeriesSuggestion } from "./use-book-series";

interface Props {
	id?: string;
}

const LibraryBookDetail: React.FC<Props> = ({ id: propId }) => {
	const id = propId ?? "";
	const router = useRouter();
	const { activeBookId, isTransferring } = useBookSync();
	const { isLoggedIn } = useSyncContext();

	const { data: book, isPending } = queryHooks.useBook(id);
	const { data: content } = queryHooks.useBookContent(id);
	const { chapters, isResolved: areChaptersResolved } = useBookChapters(id);
	const { data: allBooks } = queryHooks.useBooks();
	const { data: speedModel } = queryHooks.useStatsSpeedModel();
	const { data: highlights = [], isLoading: isHighlightsLoading } = useQuery({
		queryKey: bookKeys.highlights(id),
		queryFn: () => queries.getHighlightsByBook(id),
		enabled: !!id,
	});

	const { data: catalogMeta, isPending: isCatalogPending } = useQuery({
		queryKey: book?.catalogId ? catalogKeys.book(book.catalogId) : ["catalog", "book", "noop"],
		queryFn: ({ signal }) =>
			book?.catalogId ? getCatalogBook(book.catalogId, signal) : Promise.resolve(null),
		enabled: !!book?.catalogId,
	});

	const queryClient = useQueryClient();
	const jumpInFlightRef = useRef(false);
	const isMountedRef = useRef(true);
	useEffect(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
		};
	}, []);
	const [isTransferOpen, setIsTransferOpen] = useState(false);
	const [isBuddyReadOpen, setIsBuddyReadOpen] = useState(false);
	const [isCardOpen, setIsCardOpen] = useState(false);
	const isFinished = book ? isBookFinished(book) : false;
	const setFinished = queryHooks.useSetBookFinished();
	const { data: bookSessions } = queryHooks.useBookReadingSessions(isCardOpen ? id : "");
	const finishedCard = useMemo(() => {
		if (!isCardOpen || !book || book.finishedAt === null || !bookSessions) return null;
		return finishedCardData({
			book: {
				title: book.title,
				author: book.author,
				coverImage: allBooks?.covers.get(book.id) ?? null,
				wordCount: book.wordCount,
				finishedAt: book.finishedAt,
				positionUnit: book.positionUnit,
			},
			sessions: bookSessions,
			model: speedModel,
		});
	}, [isCardOpen, book, bookSessions, allBooks, speedModel]);
	// A share copies text, which a page book has none of; a buddy read follows its pages.
	const canShare = isLoggedIn && SYNC_ENABLED && (!book || hasWords(book));
	const canBuddyRead = isLoggedIn && SYNC_ENABLED;
	const buddyRead = useBookBuddyRead(book ?? { id, originKey: null }, canBuddyRead);
	const hasRunningBuddyRead = buddyRead?.status === "in_progress";
	const { data: cloudStorage } = useCloudStorage(isLoggedIn && SYNC_ENABLED);
	// Whether the server holds this book's text: sharing copies server-side, so a
	// book that never reached the cloud has nothing to copy yet.
	const { data: serverContentIds } = useQuery({
		queryKey: syncKeys.serverContentIds,
		queryFn: getServerContentIds,
		enabled: canShare && isBuddyReadOpen,
		staleTime: 0,
	});
	const syncedFiles = useSyncedFiles(
		canBuddyRead && isBuddyReadOpen && !!book && !hasWords(book) && !book.isCopy,
	);
	const storageReadBlocker = useStorageReadBlocker(book ?? null, canBuddyRead && isBuddyReadOpen);

	// Everything below this line MUST stay above the `if (isPending)` /
	// `if (!book)` early returns. Hooks called only on the loaded-book path
	// (e.g. useBookDeviceState, useBookDeviceActions) trigger React error
	// #310 on the first to second render transition because the hook count
	// would differ between renders.
	const links = bookCollectionLinks(queryHooks.useMembershipDetails().data?.get(id));
	const [isShowingAllLinks, setShowingAllLinks] = useState(false);
	const pdfPages = usePdfPages(book);
	const seriesSuggestion = useAuthorSeriesSuggestion(id, book?.author ?? null);
	const addNumbered = queryHooks.useAddNumberedBooks();
	const bookActions = useBookActions({
		surface: "detail",
		onDeleted: () => router.navigate({ to: "/tabs/library", replace: true }),
		extras: (b) => [
			isBookFinished(b)
				? {
						label: "Mark as not finished",
						icon: BookX,
						onSelect: () => setFinished.mutate({ id: b.id, isFinished: false }),
					}
				: {
						label: "Mark as finished",
						icon: BookCheck,
						onSelect: () => setFinished.mutate({ id: b.id, isFinished: true }),
					},
			...(isFinished
				? [{ label: "Share card", icon: ImageIcon, onSelect: () => setIsCardOpen(true) }]
				: []),
			// Shown signed out too: the sheet explains that reading together needs an account.
			...(SYNC_ENABLED && !hasRunningBuddyRead && book
				? [{ label: "Start buddy read", icon: Users, onSelect: () => setIsBuddyReadOpen(true) }]
				: []),
		],
	});
	const openBookMenu = bookActions.open;
	const headerActions = useMemo(
		() => [
			{
				label: "Edit",
				icon: Pencil,
				onClick: () =>
					void router.navigate({
						to: "/tabs/library/book/$id/edit",
						params: { id },
					}),
			},
			{
				label: "More actions",
				icon: MoreHorizontal,
				onClick: () => {
					if (book) openBookMenu(book);
				},
			},
		],
		[router, id, book, openBookMenu],
	);
	const deviceState = useBookDeviceState(book?.id ?? null);
	const deviceActions = useBookDeviceActions({
		bookId: book && hasWords(book) ? book.id : null,
		bookTitle: book?.title,
		onUpload: () => setIsTransferOpen(true),
	});
	const areCardsReady = useBookDetailReady(book);

	if (isPending) {
		return (
			<DetailShell
				cover={null}
				title="Loading..."
				primaryAction={{ label: "Loading", onClick: () => undefined, disabled: true }}
				headerActions={headerActions.map((action) => ({ ...action, disabled: true }))}
				isLoading
			/>
		);
	}

	if (!book) {
		return (
			<DetailShell
				cover={null}
				title="Book not found"
				primaryAction={{
					label: "Back to library",
					onClick: () => router.navigate({ to: "/tabs/library", replace: true }),
				}}
				errorMessage="Book not found."
			/>
		);
	}

	const cover = content?.coverImage
		? content.coverImage
		: book.catalogId
			? getCoverUrl(book.catalogId)
			: null;
	const externalUrl = book.sourceUrl
		? book.sourceUrl
		: book.catalogId
			? externalSourceUrl(book.catalogId)
			: null;
	const activeBook = allBooks?.books.find((b) => b.id === activeBookId) ?? null;
	const eyebrow =
		book.source === "standard_ebooks"
			? "Standard Ebooks"
			: book.source === "gutenberg"
				? "Project Gutenberg"
				: book.source === "url" && book.sourceUrl
					? displayHostname(book.sourceUrl)
					: null;

	// The book row is local and lands first: show the page's frame from it while
	// the late cards load, so the page never flashes blank or shifts its hero.
	if (!areCardsReady || isHighlightsLoading) {
		return (
			<DetailShell
				cover={cover}
				eyebrow={eyebrow}
				title={book.title}
				author={book.author}
				primaryAction={{ label: "Loading", onClick: () => undefined, disabled: true }}
				description={{ isPending: !!book.description || !!book.catalogId }}
				externalLink={externalUrl ? { href: externalUrl } : undefined}
				headerActions={headerActions}
			>
				<ReservedCard isPending height="60vh" />
				{bookActions.overlays}
			</DetailShell>
		);
	}

	// Pages, not time: time measures the reader, so two books at nine and four
	// hours say nothing comparable about the books.
	const pages = pdfPages && book.seriesId === null ? pdfPages.pageCount : bookPageCount(book);
	const notBackedUpIds = new Set(cloudStorage?.notBackedUp.map((b) => b.id));
	const isNotBackedUp = notBackedUpIds.has(book.id);
	const buddyReadBlocker = buddyReadBlockerFor(book, serverContentIds, notBackedUpIds);
	const buddyReadNote = pageBuddyReadNote(
		book,
		syncedFiles.data ? new Set(syncedFiles.data.files.map((f) => f.sha256)) : undefined,
	);

	// Same two steps the reader takes for an in-book jump: persist the position,
	// then let the seed effect resume from it.
	const handleChapterJump = async (startWord: number) => {
		if (jumpInFlightRef.current) return;
		jumpInFlightRef.current = true;
		try {
			await writeOutsidePosition(queryClient, book.id, wordPos(startWord));
			// `exact` matters: bookKeys.detail is a prefix of the content and
			// word-index keys, so a broad invalidation re-reads the whole book text
			// before navigating.
			await queryClient.invalidateQueries({ queryKey: bookKeys.detail(book.id), exact: true });
			if (!isMountedRef.current) return;
			router.navigate({ to: "/tabs/reader/$id", params: { id: book.id } });
		} finally {
			jumpInFlightRef.current = false;
		}
	};

	const openCollection = (collectionId: string) =>
		router.navigate({ to: "/tabs/library/collections/$id", params: { id: collectionId } });
	const tags = parseBookTags(book.tags);
	const facts = [
		// The shelf leads: it is the one fact the reader chose rather than earned.
		<StatusFact key="status" book={book} />,
		...(isShowingAllLinks ? links.ordered : links.ordered.slice(0, SHOWN_LINKS)).map(
			(detail, i) => (
				<CollectionLink
					key={detail.collectionId}
					detail={detail}
					testId={i === 0 ? "book-series-chip" : "book-collection-link"}
					onOpen={openCollection}
				/>
			),
		),
		!isShowingAllLinks && links.ordered.length > SHOWN_LINKS ? (
			<button
				key="more-collections"
				type="button"
				onClick={() => setShowingAllLinks(true)}
				className="text-primary underline-offset-2 hover:underline"
			>
				{`+${links.ordered.length - SHOWN_LINKS} more`}
			</button>
		) : null,
		links.card ? (
			<span key="card-note" data-testid="book-card-note">
				{`Listed inside the ${links.card.name} card`}
			</span>
		) : null,
		links.ordered.some((l) => l.isSeries) ? null : seriesSuggestion ? (
			<button
				key="series-suggestion"
				type="button"
				data-testid="book-series-suggestion"
				disabled={addNumbered.isPending}
				onClick={() =>
					addNumbered.mutate({
						target: { collectionId: seriesSuggestion.collectionId },
						numbers: new Map([[book.id, seriesSuggestion.index]]),
					})
				}
				className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
			>
				<Plus className="size-3" />
				{`Add to ${seriesSuggestion.name} ${formatSeriesNumber(seriesSuggestion.index)}?`}
			</button>
		) : null,
		showsRatingFact(book) ? <RatingFact key="rating" book={book} /> : null,
		pagesFact(book, pages, pdfPages ?? null),
		deviceState.isReachable && deviceState.isOnDevice ? (
			<DeviceBadge key="device" bookId={book.id} style="text" />
		) : null,
	].filter((fact) => fact !== null);

	const { minutesLeft } = summariseBookReading(
		book,
		bookPace(speedModel, book.id),
		pdfPages ?? null,
	);
	const openLabel = openReaderLabel(book, chapters, minutesLeft);

	const secondaryActions = !IS_WEB
		? deviceActions.map((a) => ({
				label: a.label,
				icon: a.icon ?? Cpu,
				onClick: a.onSelect,
				disabled: a.disabled || isTransferring,
			}))
		: [];

	return (
		<>
			<DetailShell
				cover={cover}
				eyebrow={eyebrow}
				title={book.title}
				author={book.author}
				facts={facts}
				subjects={catalogMeta?.subjects ?? undefined}
				primaryAction={{
					...openLabel,
					icon: BookOpen,
					onClick: () => router.navigate({ to: "/tabs/reader/$id", params: { id: book.id } }),
				}}
				secondaryActions={secondaryActions}
				// The reader's own description wins over the catalog blurb: they wrote
				// it knowing the catalog one was there.
				description={
					book.description
						? { text: book.description }
						: catalogMeta
							? { html: catalogMeta.description, text: catalogMeta.summary }
							: { isPending: !!book.catalogId && isCatalogPending }
				}
				externalLink={externalUrl ? { href: externalUrl } : undefined}
				headerActions={headerActions}
			>
				{isLoggedIn && !isSyncEligible(book) && (
					<div className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
						Stored on this device only. Too large to sync to the cloud.
					</div>
				)}
				{isLoggedIn && isNotBackedUp && (
					<div className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
						Not backed up: not enough cloud storage, so this book stays on this device only.
					</div>
				)}
				<BookUpgradeCard book={book} />
				{tags.length > 0 && (
					<div className="flex flex-wrap gap-2">
						{tags.map((tag) => (
							<span
								key={tag}
								className="rounded-full border border-border bg-muted px-3 py-0.5 text-muted-foreground text-xs"
							>
								{tag}
							</span>
						))}
					</div>
				)}
				{book.review && (
					<Card title="Your notes">
						<p className="m-0 whitespace-pre-wrap text-foreground/80 text-sm leading-relaxed">
							{book.review}
						</p>
					</Card>
				)}
				<GoalCard book={book} />
				<BookStatsCard book={book} />
				{canShare && <BookShares bookId={book.id} enabled={!book.seriesId} />}
				{canBuddyRead && buddyRead && <BookBuddyRead read={buddyRead} book={book} />}
				<BookJourney book={book} />
				<BookFileCard book={book} />
				<KeepOfflineRow book={book} />
				{SYNC_ENABLED && <FileSyncRow book={book} isLoggedIn={isLoggedIn} />}
				<FileLocationRow book={book} isLoggedIn={isLoggedIn} />
				<CopyPlaceRow book={book} />
				<BookChapters
					chapters={chapters}
					wordCount={book.wordCount}
					wordPosition={book.wordPosition}
					onJump={handleChapterJump}
					isResolved={areChaptersResolved}
				/>
				<BookHighlights bookId={book.id} highlights={highlights} />
				<BookSessions book={book} />
				<BookImportReport json={content?.importReport} isPageBook={isPageBook(book)} />
				<BookDangerZone
					book={book}
					onResetProgress={() => bookActions.requestReset(book)}
					onDeleteBook={() => bookActions.requestDelete(book)}
				/>
			</DetailShell>

			{!IS_WEB && (
				<TransferModal
					isOpen={isTransferOpen}
					book={isTransferOpen ? book : null}
					activeBook={activeBook}
					onDismiss={() => setIsTransferOpen(false)}
				/>
			)}

			{finishedCard && (
				<ShareCardSheet
					card={finishedCard}
					filename="lesefluss-finished"
					onClose={() => setIsCardOpen(false)}
				/>
			)}
			<StartBuddyReadSheet
				isOpen={isBuddyReadOpen}
				onClose={() => setIsBuddyReadOpen(false)}
				isLoggedIn={isLoggedIn}
				bookId={book.id}
				bookTitle={book.title}
				blocker={
					storageReadBlocker ??
					(buddyReadBlocker ? BUDDY_READ_BLOCKER_TEXT[buddyReadBlocker] : null)
				}
				note={
					isReadFromStorage(book) ? (
						<StorageReadNote book={book} fallback={buddyReadNote} />
					) : (
						buddyReadNote
					)
				}
			/>
			{bookActions.overlays}
		</>
	);
};

export default LibraryBookDetail;
