import { type ReactNode, useRef } from "react";
import { PageFailed } from "./page-failed";
import { isPaperPage, ORIGINAL_LOOK, type PageLook, pageFilter, SEPIA_PAPER } from "./page-look";
import type { PageState } from "./render-scheduler";
import { useAttachedPage } from "./use-attached-page";
import { useLate } from "./use-late";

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
}: {
	size: { width: number; height: number };
	state: PageState;
	label: string;
	isEink: boolean;
	onRetry: () => void;
	onReadAsText: (() => void) | null;
	/** Drawn over the page once its pixels are. */
	overlay?: ReactNode;
	/** One of a strip's pages, which meet without a seam: no shadow or border. */
	isFlush?: boolean;
	look?: PageLook;
	/** The overlay holds controls, the page's links. */
	hasControls?: boolean;
}) {
	const holder = useRef<HTMLDivElement>(null);
	const drawn = state.status === "drawn" ? state.page.element : null;
	useAttachedPage(holder, drawn);
	const isPending = state.status === "pending";
	const isSlow = useLate(isPending);
	const isPaper = drawn !== null && look.colours !== null && isPaperPage(drawn);
	const filter = drawn ? pageFilter(look, isPaper) : "";
	return (
		<div
			// An img's children are presentational, which would hide a failed page's buttons or its links.
			{...{ role: state.status === "failed" || hasControls ? "group" : "img", "aria-label": label }}
			// Paper only under a page that has pixels or says it failed; before that the theme's surface.
			className={`relative ${isPending ? "bg-muted" : "bg-white"} ${isFlush ? "" : isEink ? "border border-foreground" : "shadow-lg"}`}
			style={{ width: size.width, height: size.height }}
			data-testid="page-view-page"
			data-status={state.status}
		>
			<div ref={holder} className="absolute inset-0" style={filter ? { filter } : undefined} />
			{isPaper && look.colours === "sepia" && (
				<div
					aria-hidden
					className="pointer-events-none absolute inset-0 mix-blend-multiply"
					style={{ backgroundColor: SEPIA_PAPER }}
					data-testid="page-sepia"
				/>
			)}
			{state.status === "drawn" && overlay}
			{isPending && isSlow && (
				<div
					aria-hidden
					className="absolute inset-0 animate-pulse bg-foreground/5"
					data-testid="page-skeleton"
				/>
			)}
			{state.status === "failed" && (
				<PageFailed reason={state.reason} onRetry={onRetry} onReadAsText={onReadAsText} />
			)}
		</div>
	);
}
