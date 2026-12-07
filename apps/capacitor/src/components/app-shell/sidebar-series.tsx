import { cn } from "@lesefluss/ui/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Layers, ScrollText } from "lucide-react";
import type React from "react";
import { useState } from "react";
import { SerialActions } from "../../pages/library/serial-actions";
import {
	type SeriesEntry,
	SIDEBAR_SERIES_LIMIT,
	seriesEntryKey,
} from "../../pages/library/series-nav";
import {
	ALL_SERIES_PATH,
	useActiveSeriesKey,
	useSeriesEntries,
} from "../../pages/library/use-series-nav";
import { queryHooks } from "../../services/db/hooks";
import { collectionKeys } from "../../services/db/hooks/query-keys";
import { queries } from "../../services/db/queries";
import type { CollectionWithCount } from "../../services/db/queries/collections";
import { CollectionActions } from "../collections/collection-actions";
import { BOOKS_DRAG_TYPE, carries, readBooksDragData } from "../collections/drag-data";
import { planSeriesNumbers } from "../collections/series-numbering";
import { toast } from "../toast";
import { SIDEBAR_ROW, SIDEBAR_ROW_LINK, SidebarRowSlot, SidebarSection } from "./sidebar-list";
import { useActiveRowInView } from "./use-active-row-in-view";

const SERIES_ICON = "size-3.5 shrink-0 text-sidebar-foreground/50";

export function SidebarSeries({ isCollapsed }: { isCollapsed: boolean }) {
	const { entries, isPending } = useSeriesEntries();
	const activeKey = useActiveSeriesKey();
	const listRef = useActiveRowInView(activeKey, entries.length);
	const navigate = useNavigate();
	const qc = useQueryClient();
	const addNumbered = queryHooks.useAddNumberedBooks();
	const [dropId, setDropId] = useState<string | null>(null);
	const { data: collections = [] } = queryHooks.useCollections();
	const [menuFor, setMenuFor] = useState<CollectionWithCount | null>(null);
	const [serialMenuFor, setSerialMenuFor] = useState<SeriesEntry | null>(null);
	const openMenu = (entry: SeriesEntry): (() => void) | undefined => {
		if (entry.kind === "serial") return () => setSerialMenuFor(entry);
		const collection = collections.find((c) => c.id === entry.id);
		return collection ? () => setMenuFor(collection) : undefined;
	};

	const takesBooks = (e: React.DragEvent, entry: SeriesEntry) =>
		entry.kind === "book" && carries(e.dataTransfer, BOOKS_DRAG_TYPE);

	// Dropped books join after the series' highest number; members keep theirs.
	const dropBooks = async (bookIds: string[], entry: SeriesEntry) => {
		const rows = await qc.fetchQuery({
			queryKey: collectionKeys.memberRows(entry.id),
			queryFn: () => queries.getCollectionMembers(entry.id),
		});
		const members = new Map(rows.map((r) => [r.bookId, r.seriesIndex]));
		addNumbered.mutate(
			{
				target: { collectionId: entry.id },
				numbers: planSeriesNumbers(bookIds, members, "append"),
			},
			{
				onSuccess: () =>
					toast.success(
						`Added ${bookIds.length === 1 ? "1 book" : `${bookIds.length} books`} to ${entry.name}`,
					),
			},
		);
	};

	if (isCollapsed) {
		if (entries.length === 0) return null;
		return (
			<button
				type="button"
				onClick={() => navigate({ to: ALL_SERIES_PATH })}
				title="All series"
				aria-label="All series"
				className="flex w-16 shrink-0 items-center justify-center py-2 text-sidebar-foreground/70 hover:text-sidebar-foreground"
			>
				<Layers className="size-5" />
			</button>
		);
	}

	const shown = entries.slice(0, SIDEBAR_SERIES_LIMIT);
	const activeHidden =
		activeKey !== undefined &&
		activeKey !== "all" &&
		entries.some((e) => seriesEntryKey(e) === activeKey) &&
		!shown.some((e) => seriesEntryKey(e) === activeKey);

	return (
		<SidebarSection
			id="series"
			title="Series"
			createLabel="New series"
			onCreate={() => navigate({ to: "/tabs/library/collections/new", search: { series: true } })}
			listRef={listRef}
			hasActiveRow={activeKey !== undefined}
			isEmpty={!isPending && entries.length === 0}
			extra={
				<>
					<CollectionActions
						collection={menuFor}
						collections={menuFor ? [menuFor] : []}
						allCollections={collections}
						onClose={() => setMenuFor(null)}
					/>
					<SerialActions
						serial={serialMenuFor && { id: serialMenuFor.id, title: serialMenuFor.name }}
						onClose={() => setSerialMenuFor(null)}
					/>
				</>
			}
		>
			{shown.map((e) => {
				const onMenu = openMenu(e);
				return (
					<li
						key={seriesEntryKey(e)}
						data-testid="sidebar-series"
						onContextMenu={(ev) => {
							if (!onMenu) return;
							ev.preventDefault();
							onMenu();
						}}
						onDragOver={(ev) => {
							if (!takesBooks(ev, e)) return;
							ev.preventDefault();
							ev.dataTransfer.dropEffect = "copy";
							if (dropId !== e.id) setDropId(e.id);
						}}
						onDragLeave={(ev) => {
							if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setDropId(null);
						}}
						onDrop={(ev) => {
							setDropId(null);
							if (!takesBooks(ev, e)) return;
							ev.preventDefault();
							const bookIds = readBooksDragData(ev.dataTransfer);
							if (bookIds.length > 0) void dropBooks(bookIds, e);
						}}
						className={cn(
							SIDEBAR_ROW,
							dropId === e.id && "bg-primary/10 ring-1 ring-primary ring-inset",
						)}
					>
						<Link
							{...(e.kind === "serial"
								? { to: "/tabs/library/series/$id", params: { id: e.id } }
								: { to: "/tabs/library", search: { collection: e.id } })}
							data-active={activeKey === seriesEntryKey(e)}
							className={SIDEBAR_ROW_LINK}
						>
							{e.kind === "serial" ? (
								<ScrollText aria-hidden className={SERIES_ICON} />
							) : (
								<Layers aria-hidden className={SERIES_ICON} />
							)}
							<span className="min-w-0 flex-1 truncate">{e.name}</span>
						</Link>
						<SidebarRowSlot count={e.count} menuLabel={`${e.name} options`} onMenu={onMenu} />
					</li>
				);
			})}
			{/* Not only past the limit: All series is where search and sort live. */}
			{entries.length > 0 && (
				<li className={SIDEBAR_ROW}>
					<Link
						to={ALL_SERIES_PATH}
						data-active={activeKey === "all" || activeHidden}
						className={SIDEBAR_ROW_LINK}
					>
						<span className="min-w-0 flex-1 truncate">All series</span>
					</Link>
					<SidebarRowSlot count={entries.length} />
				</li>
			)}
		</SidebarSection>
	);
}
