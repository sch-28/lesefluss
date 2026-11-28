import { IconButton } from "@lesefluss/ui/icon-button";
import { cn } from "@lesefluss/ui/utils";
import { type NavigateOptions, useRouter } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import type { ComponentType, ReactNode, Ref } from "react";
import { customFrame } from "../../services/desktop";
import { PageContainer, type PageWidth } from "../page-container";
import { goBack } from "./go-back";
import { useWindowBarHeader } from "./window-bar";
import { WindowControls } from "./window-controls";

/** The sticky bar every drill-in page shares: Back, the page's title and its actions.
 *  Without a title the page's own heading names it (a book page's hero). */
export function PageHeader({
	title,
	width,
	icon: Icon,
	left,
	right,
	columnWidth,
	backTo,
	onBack,
	ref,
	isTitleHidden = false,
	isPacked = false,
	isWindowBar = false,
}: {
	title?: string;
	/** Too narrow a row for a readable title: screen readers still get it, as in the classic reader. */
	isTitleHidden?: boolean;
	/** The page's content width, so back, title and actions line up with the content column. */
	width: PageWidth;
	/** The reader's icon row: the classic reader's tight spacing, so six 44px icons leave the title room. */
	isPacked?: boolean;
	/** A narrower content column than `width`, e.g. a reader's text column at its font size. */
	columnWidth?: string;
	ref?: Ref<HTMLElement>;
	icon?: ComponentType<{ className?: string }>;
	/** Actions between Back and the title, e.g. a serial's chapter arrows. */
	left?: ReactNode;
	right?: ReactNode;
	/** Where Back goes when there is no history, e.g. after opening a link from outside the app. */
	backTo?: NavigateOptions["to"];
	/** Replaces history-back, for a page whose Back has its own target or asks first. */
	onBack?: () => void;
	/** In the frameless desktop window this row is the title bar: it drags the window and carries its buttons. */
	isWindowBar?: boolean;
}) {
	const router = useRouter();
	const frame = isWindowBar ? customFrame() : null;
	useWindowBarHeader(frame !== null);
	const row = (
		<PageContainer
			width={width}
			className={isPacked ? PACKED_ROW : "flex h-12 items-center gap-2 px-4"}
			style={columnWidth ? { maxWidth: columnWidth } : undefined}
		>
			<IconButton
				onClick={onBack ?? (() => goBack(router, backTo))}
				aria-label="Back"
				className={
					isPacked
						? "-my-1 text-muted-foreground hover:text-foreground"
						: "-my-1 -ml-3 text-muted-foreground hover:text-foreground"
				}
			>
				<ChevronLeft />
			</IconButton>
			{left}
			{Icon && <Icon className="size-5 shrink-0 text-muted-foreground" />}
			{title && (
				<h1 className={isTitleHidden ? "sr-only" : cn(HEADER_TITLE, isPacked && "px-1")}>
					{title}
				</h1>
			)}
			{(!title || isTitleHidden) && <div className="flex-1" />}
			{right}
		</PageContainer>
	);
	if (!frame) {
		return (
			<header ref={ref} className={HEADER_SHELL}>
				{row}
			</header>
		);
	}
	// The ref measures the row's own room, without the window buttons (the reader folds by it).
	return (
		<header className={HEADER_SHELL} data-window-drag="">
			<div className="flex h-12">
				<div ref={ref as Ref<HTMLDivElement>} className="min-w-0 flex-1">
					{row}
				</div>
				<WindowControls frame={frame} />
			</div>
		</header>
	);
}

// ui-rules-allow: off-grid-spacing -- the classic reader's packed icon row (LESE-275)
const PACKED_ROW = "flex h-12 items-center gap-0.5 px-1";

export const HEADER_SHELL =
	"sticky top-0 z-20 flex flex-col border-border border-b bg-background/95 pt-[var(--safe-top)] backdrop-blur";
export const HEADER_TITLE = "m-0 min-w-0 flex-1 truncate font-semibold text-base leading-5";
