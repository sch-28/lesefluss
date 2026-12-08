import { cn } from "@lesefluss/ui/utils";
import { ChevronDown, ChevronRight, MoreHorizontal, Plus } from "lucide-react";
import type React from "react";
import { useId } from "react";
import {
	type SidebarSectionId,
	setSidebarSectionCollapsed,
	useSidebarSectionCollapsed,
	useSidebarShowsCounts,
} from "./sidebar-prefs";

/** A list row: the `group` its count/menu slot answers to; the slot sits over the link's right padding. */
export const SIDEBAR_ROW = "group relative flex items-center";

export const SIDEBAR_ROW_LINK =
	"relative mx-2 flex min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 pr-11 pl-3 text-sidebar-foreground/70 text-sm no-underline outline-none transition-colors duration-150 group-hover:bg-sidebar-foreground/5 group-hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset data-[active=true]:bg-sidebar-foreground/10 data-[active=true]:text-sidebar-foreground";

// Shown at rest only where hover and focus can't reveal it.
const REVEALED =
	"pointer-events-none opacity-0 transition-opacity duration-150 focus-visible:pointer-events-auto focus-visible:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100";

/** Quiet at rest under a mouse but always clickable there, since nothing lies beneath it; shown wherever hover is missing. */
const QUIET =
	"opacity-0 transition-opacity duration-150 focus-visible:opacity-100 pointer-coarse:opacity-100 [@media(hover:none)]:opacity-100";

/**
 * The count and the row's `...` share one fixed-width cell and only crossfade,
 * so hovering a row never moves its name or count.
 */
export function SidebarRowSlot({
	count,
	menuLabel,
	onMenu,
}: {
	count?: number | null;
	menuLabel?: string;
	onMenu?: () => void;
}) {
	const showsCounts = useSidebarShowsCounts();
	return (
		<span
			data-testid="sidebar-row-slot"
			className="pointer-events-none absolute top-1/2 right-3 grid w-8 -translate-y-1/2 items-center justify-items-end"
		>
			{showsCounts && count != null && (
				<span
					className={cn(
						"text-sidebar-foreground/50 text-xs tabular-nums transition-opacity duration-150 [grid-area:1/1]",
						onMenu &&
							"pointer-coarse:opacity-0 group-hover:opacity-0 group-has-[:focus-visible]:opacity-0",
					)}
				>
					{count}
				</span>
			)}
			{onMenu && (
				<button
					type="button"
					onClick={onMenu}
					aria-label={menuLabel}
					title="More"
					className={cn(
						REVEALED,
						"inline-flex size-6 items-center justify-center rounded-md text-sidebar-foreground/60 outline-none [grid-area:1/1] hover:bg-sidebar-foreground/10 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring/50 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[:focus-visible]:pointer-events-auto group-has-[:focus-visible]:opacity-100",
					)}
				>
					<MoreHorizontal className="size-4" />
				</button>
			)}
		</span>
	);
}

/** A titled list that collapses under its heading; the choice stays on this device. */
export function SidebarSection({
	id,
	title,
	createLabel,
	onCreate,
	listRef,
	hasActiveRow = false,
	isEmpty = false,
	children,
	extra,
}: {
	id: SidebarSectionId;
	title: string;
	createLabel: string;
	onCreate: () => void;
	listRef?: React.Ref<HTMLUListElement>;
	/** The current page is one of its rows: while collapsed the heading carries the marker. */
	hasActiveRow?: boolean;
	/** Known to have no rows: the + stays shown, so the heading is never a bare label. */
	isEmpty?: boolean;
	children: React.ReactNode;
	/** Rendered whether or not the list is open: the section's menus and dialogs. */
	extra?: React.ReactNode;
}) {
	const isCollapsed = useSidebarSectionCollapsed(id);
	const listId = useId();
	const Chevron = isCollapsed ? ChevronRight : ChevronDown;
	const marksActive = isCollapsed && hasActiveRow;
	return (
		<section
			aria-label={title}
			className={cn("mt-4 short:mt-2 flex cramped:shrink-0 flex-col", !isCollapsed && "min-h-8")}
		>
			<div className="group/header flex shrink-0 items-center justify-between py-1 pr-3 pl-4">
				<h2 className="m-0 min-w-0 font-medium text-xs">
					<button
						type="button"
						aria-expanded={!isCollapsed}
						aria-controls={listId}
						aria-current={marksActive ? "true" : undefined}
						data-active={marksActive}
						onClick={() => setSidebarSectionCollapsed(id, !isCollapsed)}
						className="flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-sidebar-foreground/50 outline-none transition-colors duration-150 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[active=true]:bg-sidebar-foreground/10 data-[active=true]:text-sidebar-foreground"
					>
						<span className="truncate">{title}</span>
						<Chevron aria-hidden className="size-3 shrink-0" />
					</button>
				</h2>
				<button
					type="button"
					onClick={onCreate}
					aria-label={createLabel}
					title={createLabel}
					className={cn(
						!isEmpty && QUIET,
						"inline-flex size-6 items-center justify-center rounded-md text-sidebar-foreground/60 outline-none hover:bg-sidebar-foreground/10 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring/50 group-hover/header:opacity-100 group-has-[:focus-visible]/header:opacity-100",
					)}
				>
					<Plus className="size-4" />
				</button>
			</div>
			{/* pb-px: the flex share leaves the list a fractional height while scrolling snaps to whole
			    pixels, so without a pixel of room the last row could never show whole. */}
			<ul
				ref={listRef}
				id={listId}
				hidden={isCollapsed}
				className="m-0 min-h-0 list-none cramped:overflow-visible overflow-y-auto overflow-x-hidden p-0 pb-px"
			>
				{children}
			</ul>
			{extra}
		</section>
	);
}
