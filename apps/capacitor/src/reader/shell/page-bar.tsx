import type React from "react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Spread } from "../pages/layout/spread-plan";
import { pageLabel, pageShortLabel } from "../pages/page-label";
import type { PageZoomStore } from "../pages/page-zoom-store";
import type { PageNav } from "./layout-views/pages";
import { PageGoTo } from "./page-go-to";
import { pageAtFraction, pagePercent, pageSliderTarget } from "./page-slider";
import { PageZoomControls } from "./page-zoom-controls";
import { markTabFocus } from "./tab-focus";
import { useBarShown } from "./use-bar-shown";

type Props = React.PropsWithChildren<{
	view: PageNav;
	page: number;
	pageCount: number;
	/** The page the user browsed away from, marked on the track. */
	anchorPage: number | null;
	zoom: PageZoomStore;
	/** Right to left, the track fills and steps from the right. */
	isRtl?: boolean;
	spread?: Spread | null;
	/** Open whatever the user last did with it, e.g. while the browse row sits on it; it returns to that after. */
	isHeldOpen?: boolean;
	/** Lies over the whole bar, e.g. the browse row while browsing. */
	overlay?: ReactNode;
}>;

/**
 * The page view's bottom bar: a slider one page per step (a drag shows the page and goes there
 * on release, as a jump), the page as "12 / 200" that opens Go to page, and zoom for a mouse.
 */
export function PageBar(props: Props) {
	const { view, page, pageCount, anchorPage, zoom, isRtl = false, spread = null } = props;
	const isHeldOpen = props.isHeldOpen ?? false;
	const [isShown, setShown] = useBarShown(view);
	const [preview, setPreview] = useState<number | null>(null);
	const trackRef = useRef<HTMLDivElement>(null);
	useEffect(() => (trackRef.current ? markTabFocus(trackRef.current) : undefined), []);
	const pageAt = (event: React.PointerEvent) => {
		const rect = event.currentTarget.getBoundingClientRect();
		const along = isRtl ? rect.right - event.clientX : event.clientX - rect.left;
		return pageAtFraction(rect.width > 0 ? along / rect.width : 0, pageCount);
	};
	const fromLeft = (page: number) =>
		isRtl ? 100 - pagePercent(page, pageCount) : pagePercent(page, pageCount);
	const release = (event: React.PointerEvent) => {
		if (preview === null) return;
		setPreview(null);
		view.jumpTo(pageAt(event));
	};
	const onKeyDown = (event: React.KeyboardEvent) => {
		// A tap focuses the track too; a page turner's arrow after it must still turn the page.
		if (trackRef.current?.dataset.tabFocus === undefined) return;
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		const to = pageSliderTarget(event.key, page, pageCount, isRtl, spread);
		if (to === null) return;
		event.preventDefault();
		view.jumpTo(to);
	};
	const at = preview ?? page;
	const isResting = !isShown && preview === null && !isHeldOpen;
	return (
		<div
			className={`reader-progress-bar reader-progress-bar--window lf-scrub-bar ${isResting ? "reader-progress-bar--resting" : ""}`}
			style={{ position: "relative", width: "100%" }}
			data-testid="reader-page-bar"
			data-toast-clear={isResting ? undefined : ""}
		>
			<div className="reader-page-bar-row">
				{preview !== null && (
					<div
						className="reader-scrub-bubble"
						style={{ left: `clamp(40px, ${fromLeft(preview)}%, calc(100% - 40px))` }}
						role="status"
					>
						{pageShortLabel(preview, pageCount)}
					</div>
				)}
				<div className="reader-browse-anchor-row reader-browse-anchor-row--flush" aria-hidden>
					{anchorPage !== null && (
						<div className="reader-browse-anchor" style={{ left: `${fromLeft(anchorPage)}%` }} />
					)}
				</div>
				<div
					className={isResting ? "w-full" : "-my-5 w-full py-5"}
					onPointerDown={(event) => {
						if (event.button !== 0) return;
						event.currentTarget.setPointerCapture?.(event.pointerId);
						setShown(true);
						setPreview(pageAt(event));
					}}
					onPointerMove={(event) => preview !== null && setPreview(pageAt(event))}
					onPointerUp={release}
					onPointerCancel={() => setPreview(null)}
				>
					<div
						ref={trackRef}
						className="reader-progress-fill-track"
						aria-label="Page"
						role="slider"
						tabIndex={0}
						aria-valuenow={at + 1}
						aria-valuemin={1}
						aria-valuemax={pageCount}
						aria-valuetext={pageLabel(at, pageCount)}
						onKeyDown={onKeyDown}
					>
						<div
							className="reader-progress-fill"
							style={{
								width: `${pagePercent(at, pageCount)}%`,
								marginLeft: isRtl ? "auto" : undefined,
							}}
						/>
					</div>
				</div>
				<div className="reader-progress-label w-full">
					<div className="grid w-full grid-cols-[1fr_auto_1fr] items-center justify-items-end">
						<span className="justify-self-start">{props.children}</span>
						<PageGoTo page={page} pageCount={pageCount} onGoTo={view.jumpTo} spread={spread} />
						<PageZoomControls zoom={zoom} />
					</div>
				</div>
			</div>
			{props.overlay}
		</div>
	);
}
