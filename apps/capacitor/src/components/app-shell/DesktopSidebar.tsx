import { cn } from "@lesefluss/ui/utils";
import { Link, useLocation, useRouterState } from "@tanstack/react-router";
import {
	ChevronLeft,
	ChevronRight,
	Command as CommandIcon,
	Keyboard,
	type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { paletteOpen, shortcutSheetOpen } from "../../commands/global";
import { withKey } from "../../commands/keys";
import { useCommandKey } from "../../commands/registry";
import { FINE_POINTER_QUERY, useMediaQuery, WIDE_QUERY } from "../../hooks/use-media-query";
import { NavBadge } from "./nav-badge";
import { isSidebarListPage, useActiveNavTo, useNavBadges, useNavItems } from "./nav-items";
import { SidebarCollections } from "./sidebar-collections";
import { SidebarGoalCard } from "./sidebar-goal-card";
import { SidebarProfile } from "./sidebar-profile";
import { SidebarSeries } from "./sidebar-series";
import { SidebarSmartShelves } from "./sidebar-smart-shelves";

/** The router announces a prefix match as the current page; a link without the highlight must match exactly. */
const ONLY_ITSELF = { exact: true, includeSearch: true };

const STORAGE_KEY = "sidebar-collapsed";

export function DesktopSidebar() {
	const navTo = useActiveNavTo();
	const location = useLocation();
	const badges = useNavBadges();
	const items = useNavItems();
	const [isCollapsedWide, setIsCollapsedWide] = useState(
		() => typeof window !== "undefined" && localStorage.getItem(STORAGE_KEY) === "true",
	);
	// Below 1024 px (a tablet) the sidebar is a rail, so the page keeps its width;
	// opening it there is for the moment and leaves the stored choice alone.
	const isWide = useMediaQuery(WIDE_QUERY);
	const [isOpenNarrow, setIsOpenNarrow] = useState(false);
	const isCollapsed = isWide ? isCollapsedWide : !isOpenNarrow;
	// A collapsed rail has no list rows to carry the highlight, so Library keeps it.
	const activeTo =
		!isCollapsed && isSidebarListPage(location.pathname, location.search as Record<string, unknown>)
			? null
			: navTo;
	const setIsCollapsed = (collapsed: boolean) =>
		isWide ? setIsCollapsedWide(collapsed) : setIsOpenNarrow(!collapsed);
	const hasKeyboardTools = useMediaQuery(FINE_POINTER_QUERY);

	const href = useRouterState({ select: (state) => state.location.href });
	// biome-ignore lint/correctness/useExhaustiveDependencies: a narrow open sidebar closes on every navigation
	useEffect(() => {
		setIsOpenNarrow(false);
	}, [isWide, href]);

	useEffect(() => {
		localStorage.setItem(STORAGE_KEY, String(isCollapsedWide));
	}, [isCollapsedWide]);

	useEffect(() => {
		document.body.classList.toggle("sidebar-collapsed", isCollapsed);
		return () => {
			document.body.classList.remove("sidebar-collapsed");
		};
	}, [isCollapsed]);

	return (
		<nav
			data-desktop-sidebar
			className="hidden md:fixed md:top-[var(--title-bar-h,0px)] md:bottom-0 md:left-0 md:z-40 md:flex md:w-[var(--side-nav-w)] md:flex-col md:overflow-hidden md:border-border md:border-r md:bg-sidebar md:py-6 md:short:py-3 md:transition-[width] md:duration-200"
		>
			{/* One row tall in both states, so collapsing never moves the nav rows; the rail has no room for the logo beside its toggle. */}
			<div className={cn("mb-6 short:mb-3 flex h-8 shrink-0 items-center", !isCollapsed && "pr-2")}>
				{!isCollapsed && (
					<Link
						to="/tabs/library"
						activeOptions={ONLY_ITSELF}
						className="flex min-w-0 flex-1 items-center justify-start text-left text-sidebar-foreground no-underline outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
						aria-label="Lesefluss"
					>
						<span className="flex w-16 shrink-0 items-center justify-center">
							<img
								src={`${import.meta.env.BASE_URL}logo.svg`}
								alt=""
								width={28}
								height={28}
								className="size-7"
							/>
						</span>
						<span className="whitespace-nowrap font-semibold text-base">Lesefluss</span>
					</Link>
				)}
				<SidebarTool
					icon={isCollapsed ? ChevronRight : ChevronLeft}
					label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
					isCollapsed={isCollapsed}
					onClick={() => setIsCollapsed(!isCollapsed)}
				/>
			</div>
			<ul className="m-0 flex shrink-0 list-none flex-col p-0">
				{items.map((item) => {
					const isActive = activeTo === item.to;
					return (
						<li key={item.to}>
							<Link
								to={item.to}
								activeOptions={isActive ? undefined : ONLY_ITSELF}
								data-active={isActive}
								title={isCollapsed ? item.label : undefined}
								// The fill is a pseudo-element inset from the edges, so the icon column stays where the rail has it.
								className="relative isolate flex items-center justify-start py-2 short:py-1.5 text-left text-sidebar-foreground/70 text-sm no-underline outline-none transition-colors duration-150 before:absolute before:inset-x-2 before:inset-y-0.5 before:-z-10 before:rounded-md before:transition-colors before:duration-150 hover:text-sidebar-foreground hover:before:bg-sidebar-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset data-[active=true]:text-sidebar-foreground data-[active=true]:before:bg-sidebar-foreground/10"
							>
								<span className="relative flex w-16 shrink-0 items-center justify-center">
									<span className="relative">
										<item.icon className="size-5" />
										<NavBadge value={badges[item.to]} />
									</span>
								</span>
								{!isCollapsed && <span className="whitespace-nowrap">{item.label}</span>}
							</Link>
						</li>
					);
				})}
			</ul>
			{/* Only the lists scroll, so the main nav never leaves the screen; the fade marks the cut.
			    Each section's list scrolls on its own, so every heading and its + stay in view; a phone in
			    landscape has no room for that, so there the lists scroll as one. */}
			<div
				data-testid="sidebar-lists"
				className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden pt-3 pb-6 short:pb-3 [mask-image:linear-gradient(to_bottom,transparent,black_0.75rem,black_calc(100%-1.5rem),transparent)]"
			>
				<SidebarSmartShelves isCollapsed={isCollapsed} onExpand={() => setIsCollapsed(false)} />
				<SidebarCollections isCollapsed={isCollapsed} onExpand={() => setIsCollapsed(false)} />
				<SidebarSeries isCollapsed={isCollapsed} />
			</div>
			<div
				className={cn("flex flex-col pt-2", isCollapsed ? "items-start" : "gap-1 px-2")}
				data-testid="sidebar-footer"
			>
				<SidebarProfile isCollapsed={isCollapsed} />
				<div
					className={cn("flex", isCollapsed ? "flex-col" : "items-center gap-2 pl-1")}
					data-testid="sidebar-tools"
				>
					<SidebarGoalCard isCollapsed={isCollapsed} />
					{hasKeyboardTools && (
						<>
							<SidebarTool
								icon={CommandIcon}
								label="Command palette"
								commandId="global.palette"
								isCollapsed={isCollapsed}
								onClick={() => paletteOpen.set(true)}
							/>
							<SidebarTool
								icon={Keyboard}
								label="Keyboard shortcuts"
								commandId="global.shortcuts"
								isCollapsed={isCollapsed}
								onClick={() => shortcutSheetOpen.set(true)}
							/>
						</>
					)}
				</div>
			</div>
		</nav>
	);
}

function SidebarTool({
	icon: Icon,
	label,
	commandId,
	isCollapsed,
	onClick,
}: {
	icon: LucideIcon;
	label: string;
	commandId?: string;
	isCollapsed: boolean;
	onClick: () => void;
}) {
	const shortcut = useCommandKey(commandId ?? "");
	return (
		<button
			type="button"
			onClick={onClick}
			aria-label={label}
			title={withKey(label, shortcut)}
			className={cn(
				"flex shrink-0 items-center justify-center text-sidebar-foreground/70 outline-none transition-colors duration-150 hover:text-sidebar-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
				isCollapsed ? "w-16 py-2" : "size-8 rounded-md hover:bg-sidebar-foreground/10",
			)}
		>
			<Icon className="size-4" />
		</button>
	);
}
