import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { bitmapScale, fitPage } from "./layout/fit";
import { pageLabel } from "./page-label";
import { PageLoading } from "./page-loading";
import type { PageRenderer, PageSize } from "./page-renderer";
import { createRenderScheduler, type PageState, type RenderScheduler } from "./render-scheduler";
import { pagesInView, scrollTopFor, THUMB_GAP_PX, thumbnailLayout } from "./thumbnail-layout";
import { useAttachedPage } from "./use-attached-page";
import { useBox } from "./use-box";
import { useLate } from "./use-late";
import { useSettled } from "./use-settled";

/** Pages are asked for once the scroll has rested this long, so a fling loads none it passes. */
const THUMB_DELAY_MS = 120;
const PENDING: PageState = { status: "pending" };

type Props = {
	renderer: PageRenderer;
	/** The page shown in the reader: marked, and scrolled to on open. */
	current: number;
	onPick: (page: number) => void;
};

/**
 * Every page small, in rows, to find one by its look. Only the rows on screen
 * and one row beyond each edge exist; their pages are drawn one at a time, small, on their
 * own scheduler, and freed once scrolled away.
 */
export function ThumbnailGrid({ renderer, current, onPick }: Props) {
	const host = useRef<HTMLDivElement>(null);
	const box = useBox(host);
	const shape = useShape(renderer, current);
	const layout = useMemo(
		() =>
			box && shape
				? thumbnailLayout(box.width, renderer.pageCount, shape.height / shape.width)
				: null,
		[box, shape, renderer.pageCount],
	);
	const [scrollTop, setScrollTop] = useState(0);
	const isPlaced = useRef(false);
	useLayoutEffect(() => {
		const el = host.current;
		if (!el || !layout || !box || isPlaced.current) return;
		isPlaced.current = true;
		el.scrollTop = scrollTopFor(layout, current, box.height);
		setScrollTop(el.scrollTop);
	}, [layout, box, current]);

	const scheduler = useThumbScheduler(renderer);
	const view = layout && box ? pagesInView(layout, scrollTop, box.height) : null;
	const isResting = useSettled(scrollTop, THUMB_DELAY_MS) === scrollTop;
	const visibleKey = (isResting && view?.visible.join(",")) || "";
	const aroundKey = (isResting && view?.around.join(",")) || "";
	const cellBox = useMemo(
		() => (layout ? { width: layout.cellPx, height: layout.boxPx } : null),
		[layout],
	);
	const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio;
	useEffect(() => {
		if (!scheduler || !cellBox || !visibleKey) return;
		const listed = (key: string) => (key ? key.split(",").map(Number) : []);
		scheduler.showPages(listed(visibleKey), listed(aroundKey), (size) =>
			bitmapScale(size, fitPage(size, cellBox).scale, dpr),
		);
	}, [scheduler, visibleKey, aroundKey, cellBox, dpr]);

	const pages = view ? [...view.visible, ...view.around].sort((a, b) => a - b) : [];
	return (
		<div
			ref={host}
			className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4"
			onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
			data-testid="page-thumbnails"
		>
			{!layout && (
				<div className="relative h-full">
					<PageLoading label="Loading pages" />
				</div>
			)}
			{layout && cellBox && (
				<div className="relative" style={{ height: layout.totalPx }}>
					{pages.map((index) => (
						<Thumbnail
							key={index}
							index={index}
							pageCount={renderer.pageCount}
							at={{
								left: (index % layout.cols) * (layout.cellPx + THUMB_GAP_PX),
								top: Math.floor(index / layout.cols) * layout.rowPx,
							}}
							cell={cellBox}
							size={renderer.size(index)}
							state={scheduler?.state(index) ?? PENDING}
							isCurrent={index === current}
							onPick={onPick}
						/>
					))}
				</div>
			)}
		</div>
	);
}

function Thumbnail({
	index,
	pageCount,
	at,
	cell,
	size,
	state,
	isCurrent,
	onPick,
}: {
	index: number;
	pageCount: number;
	at: { left: number; top: number };
	cell: PageSize;
	size: PageSize | null;
	state: PageState;
	isCurrent: boolean;
	onPick: (page: number) => void;
}) {
	const holder = useRef<HTMLSpanElement>(null);
	const drawn = state.status === "drawn" ? state.page.element : null;
	useAttachedPage(holder, drawn);
	const isSlow = useLate(state.status === "pending");
	const fitted = size ? fitPage(size, cell) : cell;
	return (
		<button
			type="button"
			className="absolute flex flex-col items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
			style={{ left: at.left, top: at.top, width: cell.width }}
			aria-label={pageLabel(index, pageCount)}
			aria-current={isCurrent ? "page" : undefined}
			data-page={index + 1}
			onClick={() => onPick(index)}
		>
			<span
				className="relative flex items-center justify-center"
				style={{ width: cell.width, height: cell.height }}
			>
				{isSlow && <PageLoading label={null} isSmall />}
				<span
					ref={holder}
					// ui-rules-allow: raw-colour -- a drawn page lies on white paper in every theme; before that the sheet's own background
					className={`block ${drawn ? "bg-white" : ""} ${isCurrent ? "ring-2 ring-primary ring-offset-2 ring-offset-popover" : "ring-1 ring-border"}`}
					style={{ width: fitted.width, height: fitted.height }}
				/>
			</span>
			<span
				className={`text-xs tabular-nums ${isCurrent ? "font-semibold text-primary" : "text-muted-foreground"}`}
			>
				{index + 1}
			</span>
		</button>
	);
}

/** The shape every cell takes: the current page's, else the first page's, measured once. */
function useShape(renderer: PageRenderer, current: number): PageSize | null {
	const [shape, setShape] = useState(() => renderer.size(current) ?? renderer.size(0));
	useEffect(() => {
		if (shape) return;
		let isLive = true;
		renderer
			.measure(current)
			.catch(() => renderer.measure(0))
			.then(
				(size) => isLive && setShape(size),
				() => isLive && setShape({ width: 1, height: Math.SQRT2 }),
			);
		return () => {
			isLive = false;
		};
	}, [renderer, current, shape]);
	return shape;
}

function useThumbScheduler(renderer: PageRenderer) {
	const [, changed] = useReducer((n: number) => n + 1, 0);
	const [scheduler, setScheduler] = useState<RenderScheduler | null>(null);
	useEffect(() => {
		const created = createRenderScheduler(renderer, changed, {
			delayMs: THUMB_DELAY_MS,
			onFail: (reason) => reportPageViewFailed(reason),
		});
		setScheduler(created);
		return () => {
			created.close();
			setScheduler(null);
		};
	}, [renderer]);
	return scheduler;
}
