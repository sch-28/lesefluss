import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { encodeFilterParam } from "../../pages/library/filter-model";
import { type ShelfEntry, useSmartShelves } from "../../pages/library/use-smart-shelves";
import { ShelfActions } from "../smart-shelves/shelf-actions";
import { SIDEBAR_ROW, SIDEBAR_ROW_LINK, SidebarRowSlot, SidebarSection } from "./sidebar-list";
import { useActiveRowInView } from "./use-active-row-in-view";

type Props = {
	isCollapsed: boolean;
	onExpand: () => void;
};

export function SidebarSmartShelves({ isCollapsed, onExpand }: Props) {
	const { shelves, counts, isLoading, setBuiltInPinned } = useSmartShelves();
	const location = useLocation();
	const [menuFor, setMenuFor] = useState<ShelfEntry | null>(null);
	const navigate = useNavigate();

	const onLibrary = location.pathname === "/tabs/library";
	const search = location.search as { shelf?: string; f?: string };
	const activeId = onLibrary ? search.shelf : undefined;
	const listRef = useActiveRowInView(activeId, shelves.length);

	if (isCollapsed) {
		return (
			<button
				type="button"
				onClick={onExpand}
				title="Smart shelves"
				aria-label="Show smart shelves"
				className="flex w-16 shrink-0 items-center justify-center py-2 text-sidebar-foreground/70 hover:text-sidebar-foreground"
			>
				<Sparkles className="size-5" />
			</button>
		);
	}

	return (
		<SidebarSection
			id="smart-shelves"
			title="Smart shelves"
			createLabel="New smart shelf"
			// Starts from the library's filter as it stands.
			onCreate={() =>
				navigate({ to: "/tabs/library/shelves/new", search: onLibrary ? { f: search.f } : {} })
			}
			listRef={listRef}
			hasActiveRow={shelves.some((s) => s.id === activeId)}
			extra={
				<ShelfActions
					shelf={menuFor}
					onClose={() => setMenuFor(null)}
					setBuiltInPinned={setBuiltInPinned}
				/>
			}
		>
			{shelves.map((s) => (
				<li
					key={s.id}
					onContextMenu={(e) => {
						e.preventDefault();
						setMenuFor(s);
					}}
					data-testid="sidebar-smart-shelf"
					className={SIDEBAR_ROW}
				>
					<Link
						to="/tabs/library"
						search={{ shelf: s.id, f: s.filter ? encodeFilterParam(s.filter) : undefined }}
						data-active={activeId === s.id}
						className={SIDEBAR_ROW_LINK}
					>
						<span className="min-w-0 flex-1 truncate">{s.name}</span>
					</Link>
					<SidebarRowSlot
						count={isLoading ? null : (counts.get(s.id) ?? 0)}
						menuLabel={`${s.name} options`}
						onMenu={() => setMenuFor(s)}
					/>
				</li>
			))}
		</SidebarSection>
	);
}
