import {
	bookStatus,
	COLLECTION_DESCRIPTION_MAX,
	COLLECTION_NAME_MAX,
	normalizeSeriesKey,
} from "@lesefluss/core";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@lesefluss/ui/alert-dialog";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { Label } from "@lesefluss/ui/label";
import { useOverlayBack } from "@lesefluss/ui/overlay-back";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { Switch } from "@lesefluss/ui/switch";
import { cn } from "@lesefluss/ui/utils";
import { useBlocker, useRouter } from "@tanstack/react-router";
import { ChevronRight, FileUp, ListOrdered, Trash2 } from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CARD } from "@/components/card";
import { NotFound } from "../../components/app-shell/not-found";
import { BookSelection, type QuickFilter } from "../../components/collections/book-selection";
import { CollectionDeleteConfirm } from "../../components/collections/collection-delete-confirm";
import { ReservedCard } from "../../components/reserved-card";
import { toast } from "../../components/toast";
import { unwatchFolder, watchFolder } from "../../services/connectors/folder-watch";
import { queryHooks } from "../../services/db/hooks";
import {
	type CollectionCover,
	type CollectionWithCount,
	isCardCollection,
} from "../../services/db/queries/collections";
import type { Book } from "../../services/db/schema";
import { DangerRow, DangerZone } from "../_shared/danger-zone";
import { textareaClass } from "./book-edit-fields";
import { BookEditLayout, UnsavedMark, useIsWideLayout } from "./book-edit-layout";
import { CollectionCoverPicker } from "./collection-cover-picker";
import { announceDisplay, displayTarget } from "./collection-display-toast";
import { CollectionStreamAllRow } from "./collection-download-all";
import { collectionImportRequest } from "./collection-import-request";
import { useLibraryRefreshLabel, watchCheckWhen } from "./library-refresh-label";
import { useReadingListImport } from "./use-reading-list-import";

type Display = "shelf" | "card";

export type CollectionPageMode =
	| { kind: "create"; series?: boolean }
	| { kind: "add"; id: string }
	| { kind: "edit"; id: string };

const noop = () => {};
const NO_MEMBERS: readonly string[] = [];

const sameIds = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
	a.size === b.size && [...a].every((id) => b.has(id));

const books = (n: number) => `${n} ${n === 1 ? "book" : "books"}`;

/** Create, add-to and edit for a collection: one page, one book picker. */
const CollectionBooksPage: React.FC<{ mode: CollectionPageMode }> = ({ mode }) => {
	const collectionId = mode.kind === "create" ? null : mode.id;
	const library = queryHooks.useBooks();
	const collections = queryHooks.useCollections();
	const members = queryHooks.useCollectionBookIds(collectionId);
	const memberships = queryHooks.useCollectionMemberships();
	// Only the first fetch holds the form: a refetch while editing must not remount it.
	const formShown = useRef(false);
	const isStale = (query: { isFetching: boolean; isFetchedAfterMount: boolean }) =>
		!formShown.current && query.isFetching && !query.isFetchedAfterMount;

	if (
		library.isPending ||
		collections.isPending ||
		memberships.isPending ||
		(collectionId !== null && (members.isPending || isStale(members) || isStale(collections)))
	) {
		const cachedName = collections.data?.find((c) => c.id === collectionId)?.name;
		return <CollectionBooksLoading mode={mode} name={cachedName} />;
	}
	formShown.current = true;
	const collection = collections.data?.find((c) => c.id === collectionId) ?? null;
	if (collectionId !== null && !collection) {
		return (
			<NotFound
				title="Collection not found"
				message="This collection was deleted, maybe on another device."
				backLabel="Back to library"
				backTo="/tabs/library"
			/>
		);
	}
	return (
		<CollectionBooksForm
			mode={mode}
			collection={collection}
			members={members.data ?? NO_MEMBERS}
			books={library.data?.books ?? []}
			covers={library.data?.covers}
			memberships={memberships.data}
			allCollections={collections.data ?? []}
		/>
	);
};

/** The form's frame with its actions held off, so the page never flashes a bare line.
 *  Without the name yet the title stays blank: a generic one would swap to the name. */
const CollectionBooksLoading: React.FC<{ mode: CollectionPageMode; name?: string }> = ({
	mode,
	name,
}) => {
	const router = useRouter();
	return (
		<BookEditLayout
			title={
				mode.kind === "create"
					? mode.series
						? "New series"
						: "New collection"
					: name === undefined
						? ""
						: mode.kind === "add"
							? `Add to ${name}`
							: `Edit “${name}”`
			}
			cancelLabel="Cancel"
			saveLabel={
				mode.kind === "create"
					? mode.series
						? "Create series"
						: "Create collection"
					: mode.kind === "add"
						? "Add books"
						: "Save"
			}
			onCancel={() =>
				router.history.canGoBack()
					? router.history.back()
					: void router.navigate({ to: "/tabs/library", search: {}, replace: true })
			}
			onSave={noop}
			canSave={false}
			isSaving={false}
			isBusy={false}
		>
			<ReservedCard isPending height="60vh" />
		</BookEditLayout>
	);
};

type FormProps = {
	mode: CollectionPageMode;
	collection: CollectionWithCount | null;
	members: readonly string[];
	books: readonly Book[];
	covers?: ReadonlyMap<string, string>;
	memberships?: ReadonlyMap<string, readonly string[]>;
	allCollections?: readonly CollectionWithCount[];
};

export const CollectionBooksForm: React.FC<FormProps> = ({
	mode,
	collection,
	members,
	books: library,
	covers,
	memberships,
	allCollections = [],
}) => {
	const router = useRouter();
	const isWide = useIsWideLayout();
	const [memberIds, setMemberIds] = useState(() => new Set(members));
	const [name, setName] = useState(collection?.name ?? "");
	const opensAsSeries = mode.kind === "create" && mode.series === true;
	const [asSeries, setAsSeries] = useState(opensAsSeries);
	const isNewSeries = opensAsSeries;
	const [keepOrder, setKeepOrder] = useState(collection?.ordered ?? false);
	const storedDisplay: Display = collection && isCardCollection(collection) ? "card" : "shelf";
	const [display, setDisplay] = useState<Display>(storedDisplay);
	const [description, setDescription] = useState(collection?.description ?? "");
	const storedCover = storedCollectionCover(collection);
	const [cover, setCover] = useState<CollectionCover | null>(storedCover);
	const folder =
		collection?.sourceConnectorId && collection.sourcePath
			? { connectorId: collection.sourceConnectorId, path: collection.sourcePath }
			: null;
	const storedWatched = !!collection?.watched;
	const [watched, setWatched] = useState(storedWatched);
	useFollowStored(
		{
			name: collection?.name ?? "",
			keepOrder: collection?.ordered ?? false,
			display: storedDisplay,
			description: collection?.description ?? "",
			cover: storedCover,
			watched: storedWatched,
		},
		{ setName, setKeepOrder, setDisplay, setDescription, setCover, setWatched },
	);
	const [isDeleting, setIsDeleting] = useState(false);
	const refreshLabel = useLibraryRefreshLabel();
	// A series is always numbered.
	const ordered = keepOrder || asSeries;
	const [selected, setSelected] = useState<Set<string>>(() =>
		mode.kind === "edit" ? new Set(members) : new Set(),
	);
	// Members that change later (an import still adding, a sync pull) carry their change into
	// the picks, so the user's own picks stay and the save never undoes the refresh.
	const seenMembers = useRef(memberIds);
	useEffect(() => {
		const prev = seenMembers.current;
		const next = new Set(members);
		if (sameIds(prev, next)) return;
		seenMembers.current = next;
		const joined = [...next].filter((id) => !prev.has(id));
		const left = [...prev].filter((id) => !next.has(id));
		setMemberIds(next);
		setSelected((picks) => {
			const out = new Set(picks);
			for (const id of joined) {
				if (mode.kind === "edit") out.add(id);
				else out.delete(id);
			}
			if (mode.kind === "edit") for (const id of left) out.delete(id);
			return out;
		});
	}, [members, mode.kind]);
	const create = queryHooks.useCreateCollectionWithBooks();
	const edit = queryHooks.useEditCollection();
	const restore = queryHooks.useRestoreBooksToCollection();
	const isSaving = create.isPending || edit.isPending;

	const added = useMemo(
		() => (mode.kind === "edit" ? [...selected].filter((id) => !memberIds.has(id)) : [...selected]),
		[mode.kind, selected, memberIds],
	);
	const removed = useMemo(
		() => (mode.kind === "edit" ? [...memberIds].filter((id) => !selected.has(id)) : []),
		[mode.kind, selected, memberIds],
	);
	const trimmed = name.trim();
	// Creating a series under a live series' name joins that series; say so before the save.
	const seriesKey = mode.kind === "create" && asSeries ? normalizeSeriesKey(trimmed) : "";
	const existingSeries = seriesKey
		? allCollections.find((c) => c.seriesKey === seriesKey)
		: undefined;
	const nameChanged = mode.kind === "edit" && trimmed !== collection?.name;
	const orderChanged = mode.kind === "edit" && ordered !== collection?.ordered;
	const displayChanged = mode.kind === "edit" && display !== storedDisplay;
	const descriptionChanged =
		mode.kind === "edit" && description.trim() !== (collection?.description ?? "");
	const coverChanged = mode.kind === "edit" && !sameCover(cover, storedCover);
	const watchChanged = mode.kind === "edit" && !!folder && watched !== storedWatched;
	const memberBooks = useMemo(
		() => library.filter((b) => memberIds.has(b.id)),
		[library, memberIds],
	);
	const coverBooks = useMemo(
		() => library.filter((b) => selected.has(b.id) && covers?.has(b.id)),
		[library, selected, covers],
	);
	const pickCount = added.length + removed.length;
	const isDirty =
		mode.kind === "create"
			? trimmed !== "" || selected.size > 0 || keepOrder || asSeries !== opensAsSeries
			: pickCount > 0 ||
				nameChanged ||
				orderChanged ||
				displayChanged ||
				descriptionChanged ||
				coverChanged ||
				watchChanged;
	const canSave =
		mode.kind === "add"
			? selected.size > 0
			: trimmed !== "" &&
				(!asSeries || !!normalizeSeriesKey(trimmed)) &&
				(mode.kind === "create" || isDirty);

	// A ref, not state: the save navigates in the same tick it finishes, before
	// a re-render could tell the blocker the changes are stored.
	const isLeavingRef = useRef(false);
	// Back during a save would prompt, then the finished save steps back again.
	useOverlayBack(isSaving, noop, false);
	const blocker = useBlocker({
		shouldBlockFn: () => isDirty && !isLeavingRef.current,
		enableBeforeUnload: () => isDirty && !isLeavingRef.current,
		withResolver: true,
	});

	const readingList = useReadingListImport({
		replace: true,
		onImported: () => {
			isLeavingRef.current = true;
		},
	});

	// Raised on unmount rather than on tap: a "keep editing" in the discard
	// prompt must not open the import sheet later.
	const importOnLeaveRef = useRef(false);
	useEffect(
		() => () => {
			if (importOnLeaveRef.current) collectionImportRequest.raise();
		},
		[],
	);

	const showCollection = (id: string) =>
		router.navigate({ to: "/tabs/library", search: { collection: id }, replace: true });

	const leave = () => {
		if (router.history.canGoBack()) router.history.back();
		else if (collection) void showCollection(collection.id);
		else void router.navigate({ to: "/tabs/library", search: {}, replace: true });
	};

	const importInto = () => {
		if (!collection) return;
		importOnLeaveRef.current = true;
		if (mode.kind === "add" && router.history.canGoBack()) router.history.back();
		else void showCollection(collection.id);
	};

	const save = async () => {
		if (!canSave || isSaving) return;
		try {
			if (mode.kind === "create") {
				const row = await create.mutateAsync({
					name: trimmed,
					bookIds: [...selected],
					ordered,
					series: asSeries,
				});
				isLeavingRef.current = true;
				if (ordered && !asSeries) {
					void router.navigate({
						to: "/tabs/library/collections/$id",
						params: { id: row.id },
						replace: true,
					});
				} else void showCollection(row.id);
				return;
			}
			await edit.mutateAsync({
				id: mode.id,
				edit: {
					name: nameChanged ? trimmed : undefined,
					ordered: orderChanged ? ordered : undefined,
					display: displayChanged ? (display === "card" ? "card" : null) : undefined,
					description: descriptionChanged ? description : undefined,
					cover: coverChanged ? cover : undefined,
					add: added,
					remove: removed,
				},
			});
			if (watchChanged && folder) {
				try {
					if (watched) await watchFolder(folder, trimmed);
					else await unwatchFolder(mode.id);
				} catch {
					toast.error(watched ? "Couldn't watch its folder" : "Couldn't stop watching its folder");
				}
			}
		} catch {
			// The mutation toasts its own failure; the page stays for a retry.
			return;
		}
		isLeavingRef.current = true;
		leave();
		if (collection && removed.length > 0) {
			toast.success(`Removed ${books(removed.length)} from ${trimmed || collection.name}`, {
				action: {
					label: "Undo",
					onClick: () => restore.mutate({ collection, bookIds: removed }),
				},
			});
		}
		if (displayChanged) {
			const id = mode.id;
			const isCard = display === "card";
			announceDisplay(id, isCard, () => void router.navigate(displayTarget(id, isCard)));
		}
	};

	const quickFilters = useMemo<QuickFilter[]>(
		() => [
			{ id: "reading", label: "Reading", matches: (b) => bookStatus(b) === "reading" },
			{ id: "want", label: "Want to read", matches: (b) => bookStatus(b) === "want" },
			...(collection
				? [
						{
							id: "outside",
							label: `Not in ${collection.name}`,
							matches: (b: Book) => !memberIds.has(b.id),
						},
					]
				: isNewSeries
					? // A book can sit in a collection and a series at once, so the chip would hide good picks.
						[]
					: [
							{
								id: "outside",
								label: "Not in a collection",
								matches: (b: Book) => !memberships?.get(b.id)?.length,
							},
						]),
		],
		[collection, memberIds, memberships, isNewSeries],
	);

	const noun = asSeries ? "series" : "collection";
	const title =
		mode.kind === "create"
			? `New ${noun}`
			: mode.kind === "add"
				? `Add to ${collection?.name}`
				: `Edit “${collection?.name}”`;
	const saveLabel =
		mode.kind === "create"
			? existingSeries
				? `Add to ${existingSeries.name}`
				: selected.size > 0
					? `Create with ${books(selected.size)}`
					: `Create ${noun}`
			: mode.kind === "add"
				? selected.size > 0
					? `Add ${books(selected.size)}`
					: "Add books"
				: "Save";
	const onlyPicks =
		mode.kind === "create"
			? trimmed === "" && !keepOrder && asSeries === opensAsSeries
			: !nameChanged &&
				!orderChanged &&
				!displayChanged &&
				!descriptionChanged &&
				!coverChanged &&
				!watchChanged;
	const picksPending = mode.kind === "edit" ? pickCount : selected.size;

	return (
		<BookEditLayout
			title={title}
			status={isDirty ? <UnsavedMark isWide={isWide} /> : null}
			cancelLabel="Cancel"
			saveLabel={saveLabel}
			onCancel={leave}
			onSave={() => void save()}
			canSave={canSave}
			isSaving={isSaving}
			isBusy={isSaving}
		>
			<div className="flex flex-col gap-4">
				{mode.kind !== "add" && (
					// A form, so the Android keyboard's action key submits by implicit submission.
					<form
						className={cn(CARD, "flex flex-col gap-4")}
						onSubmit={(e) => {
							e.preventDefault();
							void save();
						}}
					>
						<div className="flex flex-col gap-2">
							<Label htmlFor="collection-name">Name</Label>
							<InputHitArea>
								<Input
									id="collection-name"
									value={name}
									maxLength={COLLECTION_NAME_MAX}
									placeholder={asSeries ? "Series name" : "Collection name"}
									enterKeyHint="done"
									onChange={(e) => setName(e.target.value)}
									aria-describedby={existingSeries ? "collection-name-exists" : undefined}
								/>
							</InputHitArea>
							{existingSeries && (
								<p id="collection-name-exists" className="m-0 text-muted-foreground text-xs">
									{existingSeries.name} is already a series. Your picks are added to it.
								</p>
							)}
						</div>
						{!asSeries && (
							<div className="flex items-center justify-between gap-3">
								<div className="min-w-0">
									<Label htmlFor="collection-ordered">Keep in order</Label>
									<p className="m-0 text-muted-foreground text-xs">
										{mode.kind === "create"
											? "Numbers books #1, #2… in the order you pick them"
											: "Numbers books in reading order; new ones go last"}
									</p>
								</div>
								<Switch id="collection-ordered" checked={ordered} onCheckedChange={setKeepOrder} />
							</div>
						)}
						{mode.kind === "edit" && (
							<>
								<div className="flex flex-col gap-2">
									<span className="font-medium text-sm">Show in library</span>
									<SegmentedControl
										aria-label="Show in library"
										value={display}
										onValueChange={setDisplay}
										options={[
											{ value: "shelf", label: "As a shelf" },
											{ value: "card", label: "As one card" },
										]}
									/>
									<p className="m-0 text-muted-foreground text-xs">
										{display === "card"
											? "One card in the library opens this collection; its books leave the library list and stay findable by search."
											: "Its books stay in the library list; the shelf chip filters to them."}
									</p>
								</div>
								<div className="flex flex-col gap-2">
									<Label htmlFor="collection-description">Description</Label>
									<textarea
										id="collection-description"
										rows={3}
										maxLength={COLLECTION_DESCRIPTION_MAX}
										className={textareaClass}
										value={description}
										onChange={(e) => setDescription(e.target.value)}
									/>
								</div>
								<CollectionCoverPicker
									value={cover}
									onChange={setCover}
									books={coverBooks}
									covers={covers ?? EMPTY_COVERS}
								/>
								{folder && (
									<div className="flex items-center justify-between gap-3">
										<div className="min-w-0">
											<Label htmlFor="collection-watch">Watch its folder</Label>
											<p className="m-0 text-muted-foreground text-xs">
												Adds new files from its storage folder {watchCheckWhen(refreshLabel)}
											</p>
										</div>
										<Switch id="collection-watch" checked={watched} onCheckedChange={setWatched} />
									</div>
								)}
								{folder && collection && (
									<CollectionStreamAllRow collection={collection} books={memberBooks} />
								)}
							</>
						)}
						{mode.kind === "create" && !isNewSeries && (
							<div className="flex items-center justify-between gap-3">
								<div className="min-w-0">
									<Label htmlFor="collection-series">As series</Label>
									<p className="m-0 text-muted-foreground text-xs">
										Kept in order and listed under Series. Series are also found from book metadata
										on import.
									</p>
								</div>
								<Switch id="collection-series" checked={asSeries} onCheckedChange={setAsSeries} />
							</div>
						)}
					</form>
				)}

				{mode.kind === "create" && !isNewSeries && (
					<button
						type="button"
						onClick={() => readingList.importReadingList(name)}
						// ui-rules-allow: card-surface -- the same dashed action as "Import new files" below
						className="flex items-center gap-3 rounded-xl border border-border border-dashed bg-card p-3 text-left hover:bg-muted"
					>
						<ListOrdered className="size-5 shrink-0 text-muted-foreground" />
						<span className="min-w-0 flex-1">
							<span className="block font-medium text-sm">Import reading order</span>
							<span className="block text-muted-foreground text-xs">
								Paste a list, load a link or pick a .cbl, as an ordered collection
							</span>
						</span>
						<ChevronRight className="size-4 text-muted-foreground" />
					</button>
				)}

				{collection && (
					<button
						type="button"
						onClick={importInto}
						// ui-rules-allow: card-surface -- a dashed drop-zone action by choice (LESE-125.22), not a card
						className="flex items-center gap-3 rounded-xl border border-border border-dashed bg-card p-3 text-left hover:bg-muted"
					>
						<FileUp className="size-5 shrink-0 text-muted-foreground" />
						<span className="min-w-0 flex-1">
							<span className="block font-medium text-sm">Import new files</span>
							<span className="block text-muted-foreground text-xs">
								They land in {mode.kind === "edit" && trimmed ? trimmed : collection.name}
							</span>
						</span>
						<ChevronRight className="size-4 text-muted-foreground" />
					</button>
				)}

				<BookSelection
					books={library}
					selected={selected}
					onSelectedChange={setSelected}
					lockedIds={mode.kind === "add" ? memberIds : undefined}
					lockedLabel={collection ? `In ${collection.name}` : undefined}
					layout={isWide ? "grid" : "rows"}
					quickFilters={quickFilters}
					showOrder={mode.kind === "create" && ordered}
					firstIds={mode.kind === "edit" ? memberIds : undefined}
					covers={covers}
					boxed={mode.kind === "edit"}
				/>
				{mode.kind === "edit" && collection && (
					<DangerZone className="mt-6">
						<DangerRow icon={Trash2} disabled={isSaving} onClick={() => setIsDeleting(true)}>
							{collection.seriesKey ? "Delete series" : "Delete collection"}
						</DangerRow>
					</DangerZone>
				)}
			</div>

			<AlertDialog
				open={blocker.status === "blocked"}
				onOpenChange={(open) => {
					if (!open) {
						if (!isLeavingRef.current) importOnLeaveRef.current = false;
						blocker.reset?.();
					}
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{onlyPicks
								? `Discard ${picksPending} ${picksPending === 1 ? "pick" : "picks"}?`
								: "Discard changes?"}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{mode.kind === "create"
								? `The ${noun} isn't created yet.`
								: "Your changes to this collection aren't saved yet."}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Keep editing</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() => {
								isLeavingRef.current = true;
								blocker.proceed?.();
							}}
						>
							Discard
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
			<CollectionDeleteConfirm
				collection={isDeleting ? collection : null}
				onClose={() => setIsDeleting(false)}
				onDeleted={() => {
					isLeavingRef.current = true;
					void router.navigate({ to: "/tabs/library", search: {}, replace: true });
				}}
			/>
			{readingList.dialog}
		</BookEditLayout>
	);
};

export default CollectionBooksPage;

const EMPTY_COVERS: ReadonlyMap<string, string> = new Map();

type StoredFields = {
	name: string;
	keepOrder: boolean;
	display: Display;
	description: string;
	cover: CollectionCover | null;
	watched: boolean;
};
type Setter<T> = (update: (value: T) => T) => void;

/**
 * A collection that changes while its form is open (a sync pull, another
 * device's rename) moves each field the user left alone to the new value, so
 * the form stays clean and a save never writes the old value back.
 */
function useFollowStored(
	stored: StoredFields,
	set: {
		setName: Setter<string>;
		setKeepOrder: Setter<boolean>;
		setDisplay: Setter<Display>;
		setDescription: Setter<string>;
		setCover: Setter<CollectionCover | null>;
		setWatched: Setter<boolean>;
	},
) {
	const seen = useRef(stored);
	const coverKey = JSON.stringify(stored.cover);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs on a stored value's change only; coverKey stands for the cover object.
	useEffect(() => {
		const prev = seen.current;
		seen.current = stored;
		const follow = <T,>(value: T, was: T, now: T, same: (a: T, b: T) => boolean = Object.is) =>
			same(value, was) ? now : value;
		set.setName((v) => follow(v, prev.name, stored.name));
		set.setKeepOrder((v) => follow(v, prev.keepOrder, stored.keepOrder));
		set.setDisplay((v) => follow(v, prev.display, stored.display));
		set.setDescription((v) => follow(v, prev.description, stored.description));
		set.setCover((v) => follow(v, prev.cover, stored.cover, sameCover));
		set.setWatched((v) => follow(v, prev.watched, stored.watched));
	}, [stored.name, stored.keepOrder, stored.display, stored.description, coverKey, stored.watched]);
}

function storedCollectionCover(
	collection: Pick<CollectionWithCount, "coverBookId" | "coverImage"> | null,
): CollectionCover | null {
	if (collection?.coverImage) return { kind: "image", image: collection.coverImage };
	if (collection?.coverBookId) return { kind: "book", bookId: collection.coverBookId };
	return null;
}

function sameCover(a: CollectionCover | null, b: CollectionCover | null): boolean {
	if (a === null || b === null) return a === b;
	if (a.kind === "book" && b.kind === "book") return a.bookId === b.bookId;
	if (a.kind === "image" && b.kind === "image") return a.image === b.image;
	return false;
}
