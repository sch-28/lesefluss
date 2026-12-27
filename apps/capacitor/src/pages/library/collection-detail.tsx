import { bookStatus, readingProgress } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
	ArrowDown,
	ArrowUp,
	BookOpen,
	Check,
	Download,
	GripVertical,
	HardDriveDownload,
	Info,
	KeyRound,
	LayoutGrid,
	Library,
	List,
	Pencil,
	Play,
	Plus,
	Settings,
	Trash2,
} from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { entryTitle } from "@/utils/entry-title";
import { ActionSheet, type ActionSheetItem } from "../../components/action-sheet";
import { CARD_TITLE } from "../../components/card";
import { formatSeriesNumber } from "../../components/collections/series-numbering";
import { needsStorageFingerprint } from "../../components/connectors/storage-fingerprint-note";
import CoverImage from "../../components/cover-image";
import { useDownloadSizeConfirm } from "../../components/download-size-confirm";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "../../components/list-row";
import { SectionHeader } from "../../components/section-header";
import { CollectionReadCards } from "../../components/social/collection-read-card";
import { TintedCover } from "../../components/tinted-cover";
import { useMediaQuery } from "../../hooks/use-media-query";
import { usePersistentString } from "../../hooks/use-persistent-string";
import { prioritiseFingerprints } from "../../services/connectors/storage-fingerprint-queue";
import { hasStoragePlace, storageReachOf } from "../../services/connectors/streamed-book";
import { queryHooks } from "../../services/db/hooks";
import { bookKeys } from "../../services/db/hooks/query-keys";
import { connectorHooks } from "../../services/db/hooks/use-connectors";
import type { Book, CollectionEntry } from "../../services/db/schema";
import { canKeepOriginals } from "../../services/originals";
import { isFirstLoad } from "../../services/query-client";
import type { SharedEntryPlace } from "../../services/social/shared-list-storage";
import { formatPercent } from "../../utils/format-percent";
import { type DetailAction, DetailShell } from "../_shared/detail-shell";
import CardMoreButton from "./card-more-button";
import { collectionCoverSrc } from "./collection-cover";
import { useCollectionDownloadAll } from "./collection-download-all";
import { requestSlotImport, usePassImportToLibrary } from "./collection-import-request";
import { isKeepBusy, keepOffline, keepOfflineRuns } from "./keep-offline-row";
import {
	type CollectionSlot,
	collectionSlots,
	dropIndex,
	joinedOrder,
	lastReadRow,
	type MovableSlot,
	movableSlots,
	moveItem,
	nextInSeries,
	numberedSlots,
	orderedRows,
	orderedSummary,
	readLabel,
	renumberSlots,
	seriesAuthor,
} from "./ordered-collection";
import { useCollectionSharing } from "./use-collection-sharing";
import { useLibraryItems } from "./use-library-items";
import { useSharedListPlaces } from "./use-shared-list-places";

type EntriesView = "covers" | "list";
const ENTRIES_VIEW_KEY = "collection-page-view";
const isEntriesView = (v: string): v is EntriesView => v === "covers" || v === "list";

/** Native drag needs a mouse; on touch a tap in reorder mode opens Move up / Move down. */
const MOUSE_QUERY = "(hover: hover) and (pointer: fine)";

type Props = { id: string };

const NO_ENTRIES: readonly CollectionEntry[] = [];

/**
 * A collection's own page: its covers, progress and
 * Continue, the description, and every entry with its read state, a book or
 * one without a book. Reorder numbers books and entries together 1..N.
 */
const CollectionDetail: React.FC<Props> = ({ id }) => {
	const navigate = useNavigate();
	const qc = useQueryClient();
	const collectionsQuery = queryHooks.useCollections();
	const collection = collectionsQuery.data?.find((c) => c.id === id);
	const { books, covers, isLoading: isLibraryLoading } = useLibraryItems();
	const membersQuery = queryHooks.useCollectionMembers(id);
	const isOrdered = !!collection?.ordered;
	const isSeries = collection?.seriesKey != null;
	const entriesQuery = queryHooks.useCollectionEntries(collection ? id : null);
	const reorder = queryHooks.useReorderCollection();
	const removeFrom = queryHooks.useRemoveFromCollection();
	const canMouseDrag = useMediaQuery(MOUSE_QUERY);
	const [view, setView] = usePersistentString(ENTRIES_VIEW_KEY, isEntriesView, "covers");
	const [isReordering, setReordering] = useState(false);
	const [menuFor, setMenuFor] = useState<CollectionSlot | null>(null);
	const connections = connectorHooks.useConnections().data;
	const sizeConfirm = useDownloadSizeConfirm("book");
	const [dragFrom, setDragFrom] = useState<number | null>(null);
	const [dropAt, setDropAt] = useState<{ index: number; after: boolean } | null>(null);

	const booksById = useMemo(() => new Map(books.map((b) => [b.id, b])), [books]);
	const rows = useMemo(() => {
		const members = membersQuery.data ?? [];
		return isOrdered ? orderedRows(members, booksById, isSeries) : joinedOrder(members, booksById);
	}, [membersQuery.data, booksById, isOrdered, isSeries]);
	const memberBooks = useMemo(() => rows.map((row) => row.book), [rows]);
	const entries = entriesQuery.data ?? NO_ENTRIES;
	const stored = useMemo(
		() =>
			isOrdered
				? collectionSlots(rows, entries, isSeries)
				: [
						...rows.map<CollectionSlot>((row) => ({ kind: "book", row, index: null })),
						...entries.map<CollectionSlot>((entry) => ({ kind: "entry", entry, index: null })),
					],
		[rows, entries, isOrdered, isSeries],
	);
	// The moved order shows at once; the refetch after the write replaces it.
	const [optimistic, setOptimistic] = useState<MovableSlot[] | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new stored order is the reset trigger
	useEffect(() => setOptimistic(null), [stored]);
	const slots: readonly CollectionSlot[] = optimistic ?? stored;
	const movable = useMemo(() => movableSlots(slots), [slots]);
	const shown = isReordering ? movable : slots;
	const sharing = useCollectionSharing(collection, slots);
	const downloadAll = useCollectionDownloadAll(collection, memberBooks);
	usePassImportToLibrary(id);
	// Reading the list together matches both readers' books by their files' fingerprints.
	const unfingerprintedKey =
		sharing.together.length > 0
			? memberBooks
					.filter(needsStorageFingerprint)
					.map((b) => b.id)
					.join("\n")
			: "";
	useEffect(() => {
		if (unfingerprintedKey)
			void prioritiseFingerprints(unfingerprintedKey.split("\n"), { retry: false }).catch(() => {});
	}, [unfingerprintedKey]);
	const listPlaces = useSharedListPlaces(sharing.heldShare, entries);
	const senderName = sharing.heldShare?.sender?.name ?? "your friend";

	const isLoading =
		isLibraryLoading ||
		isFirstLoad(collectionsQuery) ||
		isFirstLoad(membersQuery) ||
		(!!collection && isFirstLoad(entriesQuery));

	const openBook = (book: Book) => {
		qc.setQueryData(bookKeys.detail(book.id), book);
		navigate({
			to: "/tabs/reader/$id",
			params: { id: book.id },
			search: isOrdered ? { collection: id } : {},
		});
	};
	const openBookById = (bookId: string) => {
		const book = booksById.get(bookId);
		if (book) openBook(book);
		else navigate({ to: "/tabs/reader/$id", params: { id: bookId }, search: { collection: id } });
	};
	const openAddBooks = () => navigate({ to: "/tabs/library/collections/$id/add", params: { id } });
	const importFor = (slot: Exclude<CollectionSlot, { kind: "book" }>) =>
		requestSlotImport(
			slot.kind === "entry"
				? { collectionId: id, kind: "entry", entryId: slot.entry.id, index: slot.index }
				: { collectionId: id, kind: "number", index: slot.index },
		);

	const commit = (next: MovableSlot[]) => {
		const writes = renumberSlots(next);
		if (writes.books.length === 0 && writes.entries.length === 0) return;
		setOptimistic(numberedSlots(next));
		reorder.mutate(
			{ collectionId: id, order: writes.books, entries: writes.entries },
			{ onError: () => setOptimistic(null) },
		);
	};
	const move = (from: number, to: number) => {
		if (from === to || to < 0 || to >= movable.length) return;
		commit(moveItem(movable, from, to));
	};

	if (isLoading || !collection) {
		const isGone = !isLoading && !collection;
		return (
			<DetailShell
				cover={null}
				coverArt={<CoverFan books={[]} covers={covers} picture={null} />}
				title={isGone ? "Collection" : ""}
				width="grid"
				isLoading={!isGone}
				errorMessage={isGone ? "That collection no longer exists." : undefined}
				primaryAction={{
					label: "Back to library",
					onClick: () => navigate({ to: "/tabs/library" }),
				}}
			/>
		);
	}

	const next = isOrdered ? nextInSeries(rows) : null;
	const lastRead = isOrdered ? null : lastReadRow(rows);
	const current = next?.row ?? lastRead;
	const total = rows.length + entries.length;
	const { finished } = orderedSummary(rows);
	const missing = slots.filter((s) => s.kind !== "book").length;
	const noun = isSeries ? "Series" : isOrdered ? "Reading order" : "Collection";

	const primaryAction: DetailAction =
		next && rows.length > 0
			? {
					label: next.label,
					detail: entryTitle(next.row.book.title, next.row.shownIndex),
					icon: Play,
					onClick: () => openBook(next.row.book),
				}
			: lastRead
				? {
						label: "Continue",
						detail: lastRead.book.title,
						icon: Play,
						onClick: () => openBook(lastRead.book),
					}
				: { label: "Add books", icon: Plus, onClick: openAddBooks };
	const secondaryActions: DetailAction[] = [
		{
			label: "Show in library",
			icon: Library,
			onClick: () => navigate({ to: "/tabs/library", search: { collection: id } }),
		},
		...(primaryAction.label === "Add books"
			? []
			: [{ label: "Add books", icon: Plus, onClick: openAddBooks }]),
		...downloadAll.actions,
		...sharing.togetherActions,
	];

	const menuItems = (slot: CollectionSlot): ActionSheetItem[] => {
		const at = slot.kind === "gap" ? -1 : movable.indexOf(slot);
		const moves: ActionSheetItem[] = isReordering
			? [
					{
						label: "Move up",
						icon: ArrowUp,
						disabled: at <= 0,
						onSelect: () => move(at, at - 1),
					},
					{
						label: "Move down",
						icon: ArrowDown,
						disabled: at < 0 || at >= movable.length - 1,
						onSelect: () => move(at, at + 1),
					},
				]
			: [];
		if (slot.kind === "book") {
			const book = slot.row.book;
			const keepState = keepOfflineRuns.get(book.id).kind;
			const canKeep =
				!book.filePath &&
				canKeepOriginals() &&
				hasStoragePlace(book) &&
				storageReachOf(book, connections) === "here";
			return [
				{ label: "Open", icon: BookOpen, onSelect: () => openBook(book) },
				{
					label: "Book details",
					icon: Info,
					onSelect: () => navigate({ to: "/tabs/library/book/$id", params: { id: book.id } }),
				},
				...(canKeep
					? [
							{
								label: isKeepBusy(keepState) ? "Downloading for offline…" : "Keep offline",
								icon: HardDriveDownload,
								disabled: isKeepBusy(keepState),
								onSelect: () =>
									void keepOffline(book, { confirmSize: sizeConfirm.confirmSize, queryClient: qc }),
							},
						]
					: []),
				...moves,
				{
					label: `Remove from ${isSeries ? "series" : "collection"}`,
					icon: Trash2,
					destructive: true,
					onSelect: () => removeFrom(collection, { title: book.title, bookId: book.id }),
				},
			];
		}
		const place = slot.kind === "entry" ? listPlaces.placeOf(slot.entry.id) : null;
		return [
			...(slot.kind === "entry" ? placeActions(slot.entry, place) : []),
			{ label: "Import", icon: Download, onSelect: () => importFor(slot) },
			...moves,
			...(slot.kind === "entry"
				? [
						{
							label: "Remove entry",
							icon: Trash2,
							destructive: true,
							onSelect: () =>
								removeFrom(collection, { title: slot.entry.title, entryId: slot.entry.id }),
						},
					]
				: []),
		];
	};

	const placeActions = (
		entry: CollectionEntry,
		place: SharedEntryPlace | null,
	): ActionSheetItem[] => {
		if (isReordering || !place) return [];
		switch (place.kind) {
			case "add":
				return [
					{
						label: listPlaces.addingId === entry.id ? "Adding…" : `Add from ${place.label}`,
						icon: HardDriveDownload,
						disabled: listPlaces.addingId !== null,
						onSelect: () => listPlaces.add(entry, place),
					},
				];
			case "needs-access":
				return [{ label: "Get access", icon: KeyRound, onSelect: listPlaces.getAccess }];
			case "not-here":
				return [
					{
						label: `Set up ${place.label} here`,
						icon: Settings,
						onSelect: () => navigate({ to: "/tabs/settings/storage" }),
					},
				];
			case "file-missing":
				return [];
		}
	};

	const onSlot = (slot: CollectionSlot) => {
		if (slot.kind === "book" && !isReordering) openBook(slot.row.book);
		// A gap has nothing to remove or move: its one action runs at once.
		else if (slot.kind === "gap") importFor(slot);
		else setMenuFor(slot);
	};

	const dragProps = (index: number): React.HTMLAttributes<HTMLElement> & { draggable?: boolean } =>
		isReordering && canMouseDrag
			? {
					draggable: true,
					onDragStart: () => setDragFrom(index),
					onDragOver: (e) => {
						if (dragFrom === null) return;
						e.preventDefault();
						const box = e.currentTarget.getBoundingClientRect();
						const after =
							view === "covers"
								? e.clientX > box.left + box.width / 2
								: e.clientY > box.top + box.height / 2;
						if (dropAt?.index !== index || dropAt.after !== after) setDropAt({ index, after });
					},
					onDrop: (e) => {
						e.preventDefault();
						if (dragFrom !== null && dropAt) {
							move(dragFrom, dropIndex(dragFrom, dropAt.index, dropAt.after));
						}
						setDragFrom(null);
						setDropAt(null);
					},
					onDragEnd: () => {
						setDragFrom(null);
						setDropAt(null);
					},
				}
			: {};

	const slotKey = (slot: CollectionSlot) =>
		slot.kind === "book"
			? `b:${slot.row.book.id}`
			: slot.kind === "entry"
				? `e:${slot.entry.id}`
				: `g:${slot.index}`;
	const numberOf = (slot: CollectionSlot) =>
		isOrdered && slot.index !== null ? formatSeriesNumber(slot.index) : null;
	// Reordering opens the menu with a tap; a gap's one action runs at once.
	const menuButtonFor = (slot: CollectionSlot) =>
		isReordering || slot.kind === "gap" ? undefined : () => setMenuFor(slot);
	const placeLine = (slot: CollectionSlot): PlaceLine | null => {
		if (slot.kind !== "entry") return null;
		const place = listPlaces.placeOf(slot.entry.id);
		if (!place) return null;
		if (listPlaces.addingId === slot.entry.id) return { short: "Adding…", long: "Adding…" };
		return placeLineOf(place, senderName);
	};

	return (
		<DetailShell
			cover={null}
			coverArt={
				<CoverFan
					books={rows.slice(0, 3).map((r) => r.book)}
					covers={covers}
					picture={collectionCoverSrc(
						collection,
						rows.map((r) => r.book),
						covers,
					)}
				/>
			}
			width="grid"
			eyebrow={sharing.sharedBy ?? noun}
			title={collection.name}
			author={seriesAuthor(rows)}
			statsLine={
				<div className="flex w-full flex-col gap-2" data-testid="collection-stats">
					<span>
						{[readLabel(rows, entries.length), missing > 0 ? `${missing} missing` : null]
							.filter(Boolean)
							.join(" · ")}
					</span>
					<Progress
						value={total > 0 ? (finished / total) * 100 : 0}
						aria-label={`${finished} of ${total} read`}
						className="h-1.5 max-w-60"
					/>
				</div>
			}
			primaryAction={primaryAction}
			secondaryActions={secondaryActions}
			headerActions={[
				...(sharing.headerAction ? [sharing.headerAction] : []),
				{
					label: "Edit collection",
					icon: Pencil,
					onClick: () => navigate({ to: "/tabs/library/collections/$id/edit", params: { id } }),
				},
			]}
			descriptionBelow={collection.description}
		>
			{sharing.updateBanner}
			{downloadAll.status}
			{downloadAll.dialog}
			<CollectionReadCards
				items={sharing.together}
				onOpenBook={openBookById}
				onOpenBuddyRead={(buddyReadId) =>
					navigate({ to: "/tabs/social/buddy-read/$id", params: { id: buddyReadId } })
				}
			/>
			<section className="mt-6" data-testid="collection-entries">
				<SectionHeader
					title="Entries"
					className="flex-wrap items-center"
					aside={
						<div className="flex flex-wrap items-center gap-2">
							{isOrdered && movable.length > 1 && (
								<Button
									variant={isReordering ? "default" : "ghost"}
									size="sm"
									onClick={() => setReordering((r) => !r)}
									data-testid="collection-reorder"
								>
									{isReordering ? "Done" : "Reorder"}
								</Button>
							)}
							<SegmentedControl
								aria-label="Show entries as"
								className="w-auto"
								value={view}
								onValueChange={setView}
								options={[
									{
										value: "covers",
										label: <LayoutGrid className="size-4" />,
										ariaLabel: "Covers",
									},
									{ value: "list", label: <List className="size-4" />, ariaLabel: "List" },
								]}
							/>
						</div>
					}
				/>
				{isReordering && (
					<p
						className="mb-3 flex items-start gap-2 rounded-md bg-muted p-3 text-muted-foreground text-sm"
						data-testid="reorder-hint"
					>
						<Info className="mt-0.5 size-4 shrink-0" />
						<span>
							Drag to reorder with a mouse; on touch tap a cover, then Move up or Move down. Every
							move numbers the entries 1 to {movable.length}.
						</span>
					</p>
				)}
				{shown.length === 0 ? (
					<p className="m-0 py-6 text-center text-muted-foreground text-sm">
						No books in this {isSeries ? "series" : "collection"} yet.
					</p>
				) : view === "covers" ? (
					<ol className="m-0 grid list-none grid-cols-3 gap-3 p-0 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
						{shown.map((slot, i) => (
							<li
								key={slotKey(slot)}
								{...dragProps(i)}
								className={cn(
									"rounded-sm",
									dragFrom === i && "opacity-40",
									dropAt?.index === i && "ring-2 ring-primary ring-offset-2 ring-offset-background",
								)}
							>
								<CoverTile
									slot={slot}
									number={numberOf(slot)}
									place={placeLine(slot)}
									cover={slot.kind === "book" ? (covers.get(slot.row.book.id) ?? null) : null}
									isCurrent={slot.kind === "book" && slot.row.book.id === current?.book.id}
									isReordering={isReordering}
									onClick={() => onSlot(slot)}
									onMenu={menuButtonFor(slot)}
								/>
							</li>
						))}
						{isReordering && (
							<li>
								<button
									type="button"
									onClick={openAddBooks}
									className="flex aspect-2/3 w-full flex-col items-center justify-center gap-1 rounded-sm border border-border border-dashed bg-transparent text-muted-foreground text-xs"
								>
									<Plus className="size-5" />
									Add books
								</button>
							</li>
						)}
					</ol>
				) : (
					<ol className="m-0 list-none p-0">
						{shown.map((slot, i) => (
							<li
								key={slotKey(slot)}
								{...dragProps(i)}
								className={cn(
									"border-border border-b last:border-b-0",
									dragFrom === i && "opacity-40",
									dropAt?.index === i &&
										(dropAt.after
											? "shadow-[inset_0_-2px_0_0_var(--color-primary)]"
											: "shadow-[inset_0_2px_0_0_var(--color-primary)]"),
								)}
							>
								<EntryRow
									slot={slot}
									number={numberOf(slot)}
									place={placeLine(slot)}
									isCurrent={slot.kind === "book" && slot.row.book.id === current?.book.id}
									isReordering={isReordering}
									onClick={() => onSlot(slot)}
									onMenu={menuButtonFor(slot)}
								/>
							</li>
						))}
					</ol>
				)}
			</section>

			<ActionSheet
				open={!!menuFor}
				onOpenChange={(open) => {
					if (!open) setMenuFor(null);
				}}
				title={menuFor ? slotTitle(menuFor, isOrdered) : undefined}
				items={menuFor ? menuItems(menuFor) : []}
			/>
			{sharing.sheet}
			{listPlaces.sheet}
			{sizeConfirm.dialog}
		</DetailShell>
	);
};

function slotTitle(slot: CollectionSlot, isOrdered: boolean): string {
	const badge = isOrdered ? slot.index : null;
	if (slot.kind === "book") return entryTitle(slot.row.book.title, badge);
	if (slot.kind === "entry") return entryTitle(slot.entry.title, badge);
	return formatSeriesNumber(slot.index);
}

/** The collection's picture, else up to three covers fanned in the hero's cover box, the first book on top. */
function CoverFan({
	books,
	covers,
	picture,
}: {
	books: readonly Book[];
	covers: ReadonlyMap<string, string>;
	picture: string | null;
}) {
	if (picture) {
		return (
			<div
				className="relative mx-6 aspect-2/3 w-28 shrink-0 overflow-hidden rounded-md border border-border bg-muted shadow-sm"
				aria-hidden
				data-testid="collection-picture"
			>
				<CoverImage src={picture} alt="" fallback={null} />
			</div>
		);
	}
	const fan = books.length > 0 ? books : [null];
	const tilt = ["-rotate-6 -translate-x-3", "rotate-6 translate-x-3", ""];
	const order = fan.length === 1 ? [""] : fan.length === 2 ? tilt.slice(0, 2) : tilt;
	// The tilted back covers reach about 20px past the box: the margin keeps them off the screen edge and the title.
	return (
		<div
			className="relative mx-6 aspect-2/3 w-28 shrink-0"
			aria-hidden
			data-testid="collection-fan"
		>
			{[...fan].reverse().map((book, i) => (
				<div
					key={book?.id ?? "empty"}
					data-book-id={book?.id}
					className={cn(
						"absolute inset-0 overflow-hidden rounded-md border border-border bg-muted shadow-sm",
						order[i],
					)}
				>
					<CoverImage
						src={book ? (covers.get(book.id) ?? null) : null}
						alt=""
						fallback={
							book ? (
								<TintedCover title={book.title} />
							) : (
								<div className="flex h-full items-center justify-center text-muted-foreground">
									<Library className="size-8" />
								</div>
							)
						}
					/>
				</div>
			))}
		</div>
	);
}

/** What a place without a book can do with where the sender's list says it is kept. */
type PlaceLine = { short: string; long: string; tone?: "action" | "fixable" };

const PLACE_TONE = {
	action: "font-medium text-primary",
	fixable: "font-medium text-foreground",
} as const;

function placeLineOf(place: SharedEntryPlace, sender: string): PlaceLine {
	switch (place.kind) {
		case "add":
			return { short: `Add from ${place.label}`, long: `Add from ${place.label}`, tone: "action" };
		case "needs-access":
			return {
				short: "Needs access",
				long: `Needs access to ${sender}'s storage`,
				tone: "fixable",
			};
		case "not-here":
			return {
				short: "Not connected here",
				long: `In ${place.label}, not connected here`,
				tone: "fixable",
			};
		case "file-missing":
			return { short: "File not found", long: `File not found in ${place.label}` };
	}
}

type SlotProps = {
	slot: CollectionSlot;
	number: string | null;
	/** Set on a shared list's place without a book that names where it is kept. */
	place?: PlaceLine | null;
	isCurrent: boolean;
	isReordering: boolean;
	onClick: () => void;
	onMenu?: () => void;
};

function ReadMark({ book }: { book: Book }) {
	const status = bookStatus(book);
	if (status === "finished") {
		return (
			<span className="absolute right-1 bottom-1 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
				<Check className="size-3" aria-label="Finished" />
			</span>
		);
	}
	if (status === "reading") {
		return (
			<span className="absolute right-1 bottom-1 rounded-sm bg-background/85 px-1.5 py-0.5 font-semibold text-2xs text-foreground tabular-nums">
				{formatPercent(readingProgress(book))}
			</span>
		);
	}
	return null;
}

function CoverTile({
	slot,
	number,
	place,
	cover,
	isCurrent,
	isReordering,
	onClick,
	onMenu,
}: SlotProps & { cover: string | null }) {
	const title =
		slot.kind === "gap"
			? null
			: entryTitle(
					slot.kind === "book" ? slot.row.book.title : slot.entry.title,
					number ? slot.index : null,
				);
	const isMissing = slot.kind !== "book";
	return (
		<div className="relative">
			<button
				type="button"
				onClick={onClick}
				data-testid={isMissing ? "collection-missing" : "collection-book"}
				aria-label={[number, title ?? (isMissing ? "Not in library" : null), place?.long]
					.filter(Boolean)
					.join(" ")}
				className="flex w-full select-none flex-col rounded-sm border-0 bg-transparent p-0 text-left text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
			>
				<span
					className={cn(
						"relative block aspect-2/3 w-full overflow-hidden rounded-sm",
						isMissing
							? "flex flex-col items-center justify-center gap-1 border border-border border-dashed p-1 text-center text-muted-foreground text-xs"
							: "border border-border bg-muted",
						isCurrent && "ring-2 ring-primary ring-offset-2 ring-offset-background",
					)}
				>
					{slot.kind === "book" ? (
						<>
							<CoverImage
								src={cover}
								alt=""
								fallback={<TintedCover title={slot.row.book.title} />}
							/>
							{number && (
								<span
									className="absolute bottom-1.5 left-1.5 rounded-sm bg-background/85 px-1 font-semibold text-2xs text-foreground tabular-nums"
									data-testid="entry-number"
								>
									{number}
								</span>
							)}
							<ReadMark book={slot.row.book} />
						</>
					) : (
						<>
							{number && (
								<span className="font-semibold" data-testid="entry-number">
									{number}
								</span>
							)}
							<span className={cn("line-clamp-3", place?.tone && PLACE_TONE[place.tone])}>
								{place?.short ?? "Not in library"}
							</span>
						</>
					)}
					{isReordering && (
						<span className="absolute top-1 left-1 rounded-sm bg-background/80 p-0.5 text-foreground">
							<GripVertical className="size-4" />
						</span>
					)}
				</span>
				{/* A gap's tile says it all inside; the empty line keeps the grid's rows even. */}
				<span className={cn(CARD_TITLE, "px-0.5 pt-1")}>{title ?? "\u00a0"}</span>
			</button>
			{onMenu && title && (
				<CardMoreButton title={title} onMenu={onMenu} className="absolute top-1.5 right-1.5" />
			)}
		</div>
	);
}

function EntryRow({ slot, number, place, isCurrent, isReordering, onClick, onMenu }: SlotProps) {
	const book = slot.kind === "book" ? slot.row.book : null;
	const title =
		slot.kind === "gap"
			? "Not in library"
			: entryTitle(
					slot.kind === "book" ? slot.row.book.title : slot.entry.title,
					number ? slot.index : null,
				);
	const status = book ? bookStatus(book) : null;
	const sub = !book
		? (place?.long ?? "Not in library")
		: status === "finished"
			? "Finished"
			: status === "reading"
				? formatPercent(readingProgress(book))
				: (book.author ?? "");
	return (
		<div className="flex items-center gap-2">
			<button
				type="button"
				onClick={onClick}
				data-testid={book ? "collection-book" : "collection-missing"}
				className={cn(
					LIST_ROW,
					"min-w-0 flex-1 border-0 bg-transparent px-0 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none",
				)}
			>
				{isReordering && <GripVertical className="text-muted-foreground" />}
				{number && (
					<span className="w-10 shrink-0 text-muted-foreground text-sm tabular-nums">{number}</span>
				)}
				<span className="flex min-w-0 flex-1 flex-col">
					<span
						className={cn(
							LIST_ROW_LABEL,
							"truncate",
							!book && "text-muted-foreground",
							isCurrent && "font-semibold",
						)}
					>
						{title}
					</span>
					{sub && (
						<span className={cn(LIST_ROW_SUB, "truncate", place?.tone && PLACE_TONE[place.tone])}>
							{sub}
						</span>
					)}
				</span>
				{status === "finished" && <Check className="text-primary" aria-hidden />}
			</button>
			{onMenu && <CardMoreButton title={title} onMenu={onMenu} className="shrink-0" />}
		</div>
	);
}

export default CollectionDetail;
