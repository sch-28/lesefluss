import { LoaderCircle } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { PageFailed } from "./page-failed";
import type { PageState } from "./render-scheduler";
import { useLate } from "./use-late";

/**
 * One page at its fitted size, its pixels as drawn: never inverted or tinted,
 * only the frame around it takes the theme.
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
}) {
	const holder = useRef<HTMLDivElement>(null);
	const drawn = state.status === "drawn" ? state.page.element : null;
	useLayoutEffect(() => {
		const host = holder.current;
		if (!host || !drawn) return;
		drawn.setAttribute("draggable", "false");
		drawn.setAttribute("aria-hidden", "true");
		drawn.style.width = "100%";
		drawn.style.height = "100%";
		drawn.style.display = "block";
		host.replaceChildren(drawn);
		return () => {
			if (drawn.parentNode === host) host.removeChild(drawn);
		};
	}, [drawn]);
	const isSlow = useLate(state.status === "pending");
	return (
		<div
			// An img's children are presentational, which would hide a failed page's buttons.
			{...{ role: state.status === "failed" ? "group" : "img", "aria-label": label }}
			className={`relative bg-white ${isFlush ? "" : isEink ? "border border-foreground" : "shadow-lg"}`}
			style={{ width: size.width, height: size.height }}
			data-testid="page-view-page"
			data-status={state.status}
		>
			<div ref={holder} className="absolute inset-0" />
			{state.status === "drawn" && overlay}
			{state.status === "pending" && isSlow && (
				// ui-rules-allow: raw-colour -- sits on the white page, which keeps its colours in every theme
				<div className="absolute inset-0 flex items-center justify-center text-neutral-500">
					<LoaderCircle aria-hidden className="size-8 animate-spin" />
				</div>
			)}
			{state.status === "failed" && (
				<PageFailed reason={state.reason} onRetry={onRetry} onReadAsText={onReadAsText} />
			)}
		</div>
	);
}
