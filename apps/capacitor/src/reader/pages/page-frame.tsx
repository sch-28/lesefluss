import { type ReactNode, useRef } from "react";
import { DarkPaper } from "./dark-paper";
import { PageDetailLayer } from "./page-detail-layer";
import { PageFailed } from "./page-failed";
import { PageLoading } from "./page-loading";
import { isPaperPage, ORIGINAL_LOOK, type PageLook, pageFilter, SEPIA_PAPER } from "./page-look";
import type { PageState } from "./render-scheduler";
import { useAttachedPage } from "./use-attached-page";
import { useLate } from "./use-late";
import type { PageDetail } from "./use-page-detail";

const NO_DETAILS: readonly PageDetail[] = [];

/**
 * One page at its fitted size, its pixels as drawn under the book's page look;
 * the area around it takes the app theme.
 */
export function PageFrame({
	size,
	state,
	label,
	isEink,
	onRetry,
	onReadAsText,
	overlay = null,
	isFlush = false,
	look = ORIGINAL_LOOK,
	hasControls = false,
	details = NO_DETAILS,
	spinsAtOnce = false,
	isTurnCopy = false,
}: {
	size: { width: number; height: number };
	state: PageState;
	label: string;
	isEink: boolean;
	onRetry: () => void;
	onReadAsText: (() => void) | null;
	/** Drawn over the page once its pixels are. */
	overlay?: ReactNode;
	/** One of a strip's pages, which meet without a seam: no shadow or edge. */
	isFlush?: boolean;
	look?: PageLook;
	/** The overlay holds controls, the page's links. */
	hasControls?: boolean;
	/** Tiles of the page drawn sharper than the whole, over it. */
	details?: readonly PageDetail[];
	/** The spinner with no wait: a fling passes pages faster than they draw, and a bare screen reads as broken (LESE-349). */
	spinsAtOnce?: boolean;
	/** A page beside the shown one while a turn moves both; not the page on show. */
	isTurnCopy?: boolean;
}) {
	const holder = useRef<HTMLDivElement>(null);
	const drawn = state.status === "drawn" ? state.page.element : null;
	useAttachedPage(holder, drawn);
	const isPending = state.status === "pending";
	const isSlow = useLate(isPending && !spinsAtOnce);
	const isPaper = drawn !== null && look.colours !== null && isPaperPage(drawn);
	const filter = drawn ? pageFilter(look, isPaper) : "";
	return (
		<div
			// An img's children are presentational, which would hide a failed page's buttons or its links.
			{...{ role: state.status === "failed" || hasControls ? "group" : "img", "aria-label": label }}
			// Paper only under a page that has pixels or says it failed; before that the reader's own background.
			className={`relative ${isPending ? "" : "bg-white"} ${isFlush ? "" : isEink ? "border border-foreground" : "shadow-lg ring-1 ring-foreground/10"}`}
			style={{ width: size.width, height: size.height }}
			data-testid={isTurnCopy ? "page-view-turning" : "page-view-page"}
			data-status={state.status}
		>
			<div ref={holder} className="absolute inset-0" style={filter ? { filter } : undefined} />
			{drawn &&
				details.map((detail) => (
					<PageDetailLayer key={detail.id} detail={detail} filter={filter} />
				))}
			{isPaper && look.colours === "sepia" && (
				<div
					aria-hidden
					className="pointer-events-none absolute inset-0 mix-blend-multiply"
					style={{ backgroundColor: SEPIA_PAPER }}
					data-testid="page-sepia"
				/>
			)}
			{state.status === "drawn" && (
				<DarkPaper.Provider value={isPaper && look.colours === "dark"}>
					{overlay}
				</DarkPaper.Provider>
			)}
			{isPending && (spinsAtOnce || isSlow) && <PageLoading label={null} />}
			{state.status === "failed" && (
				<PageFailed reason={state.reason} onRetry={onRetry} onReadAsText={onReadAsText} />
			)}
		</div>
	);
}
