import { cn } from "@lesefluss/ui/utils";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { Library } from "lucide-react";
import type React from "react";
import { useState } from "react";
import { useFileDrop } from "../../contexts/file-drop-context";
import { queryHooks } from "../../services/db/hooks";
import type { CollectionWithCount } from "../../services/db/queries/collections";
import { useSharedCopyOwners } from "../../services/social/collection-shares";
import { IS_DESKTOP } from "../../utils/platform";
import { CollectionActions, indexBeside } from "../collections/collection-actions";
import {
	BOOKS_DRAG_TYPE,
	COLLECTION_DRAG_TYPE,
	carries,
	FILES_DRAG_TYPE,
	readBooksDragData,
} from "../collections/drag-data";
import { toast } from "../toast";
import { activeCollectionId } from "./nav-items";
import { SIDEBAR_ROW, SIDEBAR_ROW_LINK, SidebarRowSlot, SidebarSection } from "./sidebar-list";
import { useActiveRowInView } from "./use-active-row-in-view";

type Props = {
	isCollapsed: boolean;
	onExpand: () => void;
};

type DropHint = { id: string; kind: "books" | "files" | "before" | "after" };

export function SidebarCollections({ isCollapsed, onExpand }: Props) {
	const { data } = queryHooks.useCollections();
	const allCollections = data ?? [];
	const collections = allCollections.filter((c) => c.seriesKey === null);
	const move = queryHooks.useMoveCollection();
	const addBooks = queryHooks.useAddBooksToCollection();
	const navigate = useNavigate();
	const location = useLocation();
	const [menuFor, setMenuFor] = useState<CollectionWithCount | null>(null);
	const [dropHint, setDropHint] = useState<DropHint | null>(null);
	const [draggingId, setDraggingId] = useState<string | null>(null);
	const fileDrop = useFileDrop();
	const copyOwners = useSharedCopyOwners();

	const newCollection = () => navigate({ to: "/tabs/library/collections/new" });

	const activeId = activeCollectionId(location.pathname, location.search);
	const listRef = useActiveRowInView(activeId, collections.length);

	// Hidden once known to be empty; New collection stays in the palette and the library.
	if (data && collections.length === 0) return null;

	if (isCollapsed) {
		return (
			<button
				type="button"
				onClick={onExpand}
				title="Collections"
				aria-label="Show collections"
				className="flex w-16 shrink-0 items-center justify-center py-2 text-sidebar-foreground/70 hover:text-sidebar-foreground"
			>
				<Library className="size-5" />
			</button>
		);
	}

	const hintFor = (e: React.DragEvent, c: CollectionWithCount): DropHint | null => {
		if (carries(e.dataTransfer, BOOKS_DRAG_TYPE)) return { id: c.id, kind: "books" };
		if (IS_DESKTOP && fileDrop && carries(e.dataTransfer, FILES_DRAG_TYPE))
			return { id: c.id, kind: "files" };
		if (carries(e.dataTransfer, COLLECTION_DRAG_TYPE) && draggingId && draggingId !== c.id) {
			const rect = e.currentTarget.getBoundingClientRect();
			return { id: c.id, kind: e.clientY < rect.top + rect.height / 2 ? "before" : "after" };
		}
		return null;
	};

	const handleDrop = (e: React.DragEvent, c: CollectionWithCount) => {
		const hint = hintFor(e, c);
		setDropHint(null);
		if (!hint) return;
		e.preventDefault();
		if (hint.kind === "files") {
			fileDrop?.importFiles(Array.from(e.dataTransfer.files), c.id);
			return;
		}
		if (hint.kind === "books") {
			const bookIds = readBooksDragData(e.dataTransfer);
			if (bookIds.length === 0) return;
			addBooks.mutate(
				{ collectionId: c.id, bookIds },
				{
					onSuccess: () =>
						toast.success(
							`Added ${bookIds.length === 1 ? "1 book" : `${bookIds.length} books`} to ${c.name}`,
						),
				},
			);
			return;
		}
		if (!draggingId) return;
		move.mutate({
			id: draggingId,
			toIndex: indexBeside(allCollections, draggingId, c.id, hint.kind),
		});
	};

	return (
		<SidebarSection
			id="collections"
			title="Collections"
			createLabel="New collection"
			onCreate={newCollection}
			listRef={listRef}
			hasActiveRow={collections.some((c) => c.id === activeId)}
			extra={
				<CollectionActions
					collection={menuFor}
					collections={collections}
					allCollections={allCollections}
					onClose={() => setMenuFor(null)}
				/>
			}
		>
			{collections.map((c) => {
				const hint = dropHint?.id === c.id ? dropHint.kind : null;
				return (
					<li
						key={c.id}
						draggable
						onDragStart={(e) => {
							e.dataTransfer.setData(COLLECTION_DRAG_TYPE, c.id);
							e.dataTransfer.effectAllowed = "move";
							setDraggingId(c.id);
						}}
						onDragEnd={() => {
							setDraggingId(null);
							setDropHint(null);
						}}
						onDragOver={(e) => {
							const next = hintFor(e, c);
							if (!next) return;
							e.preventDefault();
							e.dataTransfer.dropEffect =
								next.kind === "books" || next.kind === "files" ? "copy" : "move";
							if (next.id !== dropHint?.id || next.kind !== dropHint.kind) setDropHint(next);
						}}
						onDragLeave={(e) => {
							if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropHint(null);
						}}
						onDrop={(e) => handleDrop(e, c)}
						onContextMenu={(e) => {
							e.preventDefault();
							setMenuFor(c);
						}}
						data-testid="sidebar-collection"
						className={cn(
							SIDEBAR_ROW,
							(hint === "books" || hint === "files") &&
								"bg-primary/10 ring-1 ring-primary ring-inset",
							hint === "before" && "shadow-[inset_0_2px_0_0_var(--color-primary)]",
							hint === "after" && "shadow-[inset_0_-2px_0_0_var(--color-primary)]",
							draggingId === c.id && "opacity-50",
						)}
					>
						<Link
							to="/tabs/library/collections/$id"
							params={{ id: c.id }}
							draggable={false}
							data-active={activeId === c.id}
							aria-current={activeId === c.id ? "page" : undefined}
							className={SIDEBAR_ROW_LINK}
						>
							<span className="min-w-0 flex-1 truncate">
								{c.name}
								{copyOwners.has(c.id) && (
									<span className="text-sidebar-foreground/50 text-xs">
										{" "}
										{copyOwners.get(c.id)}
									</span>
								)}
							</span>
						</Link>
						<SidebarRowSlot
							count={c.bookCount}
							menuLabel={`${c.name} options`}
							onMenu={() => setMenuFor(c)}
						/>
					</li>
				);
			})}
		</SidebarSection>
	);
}
