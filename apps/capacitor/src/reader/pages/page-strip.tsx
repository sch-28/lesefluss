import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useStripDrawPointers } from "./marks/strip-draw-pointers";
import type { PageLinkTarget } from "./page-content";
import { PageFrame } from "./page-frame";
import { pageLabel } from "./page-label";
import { usePageLayers } from "./page-layers";
import { PageLoading } from "./page-loading";
import { ORIGINAL_LOOK, type PageLook } from "./page-look";
import type { PinLayerInput } from "./page-pins";
import type { PageRenderer } from "./page-renderer";
import type { PageText } from "./page-text";
import { ZOOM_FIT } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";
import type { PageState } from "./render-scheduler";
import { placeAt, type StripGeometry, stripGeometry, yOf } from "./strip-geometry";
import { createHeldStrip, type HeldStrip } from "./strip-hold";
import { useBox } from "./use-box";
import { useDoubleTap } from "./use-double-tap";
import { useLate } from "./use-late";
import { useStripDetail } from "./use-strip-detail";
import { useStripScheduler } from "./use-strip-draw";
import { CROPPED_GUTTER, useStripGeometry } from "./use-strip-geometry";
import { useStripRange } from "./use-strip-range";
import { useStripTaps } from "./use-strip-taps";
import { useStripZoom } from "./use-strip-zoom";
import { withWordPress } from "./word-press-pointers";

const PENDING: PageState = { status: "pending" };
const NO_GEOMETRY = stripGeometry([]);

type Props = {
	renderer: PageRenderer;
	/** The page the strip opens at, measured first. */
	startPage: number;
	isEink: boolean;
	/** The strip is laid out and can scroll; returns the unmount. */
	onMount: (strip: HeldStrip) => () => void;
	onMiddleTap: () => void;
	/** A tap on an outer third or a swipe on e-ink, where the strip moves a screen at a time. */
	onStep: (by: 1 | -1) => void;
	look?: PageLook;
	/** A tap on one of a page's links; without it links are not shown. */
	onLink?: (target: PageLinkTarget) => void;
	pins?: PinLayerInput | null;
	end?: ReactNode;
	/** The page view's zoom, here view state only: never the reading place. */
	zoom: PageZoomStore;
	/** Back at fit after a zoom from the bar or the keys: the reading place goes back on top. */
	onFit: () => void;
	onReadAsText?: (() => void) | null;
	/** The pages' words, for a PDF with text: they can be selected. */
	text?: PageText | null;
	/** Crop margins trims the paper edge that showed where one page ends and the next begins. */
	isCropped?: boolean;
};

/**
 * Every page one under another as wide as the view allows, for webtoons. A page
 * not measured yet stands at the measured pages' usual shape; when its size lands, the
 * place at the top is kept, as the strip's own scroll. Only pages near the
 * screen are drawn.
 */
export function PageStrip(props: Props) {
	const { renderer, startPage, isEink, onMount, onMiddleTap, onStep, zoom, onFit } = props;
	const look = props.look ?? ORIGINAL_LOOK;
	const host = useRef<HTMLDivElement>(null);
	const layers = usePageLayers(host, renderer, props);
	const einkRef = useRef(isEink);
	einkRef.current = isEink;
	const box = useBox(host);
	const [opening] = useState(startPage);
	const laidOut = useRef<StripGeometry | null>(null);
	const [range, readRange] = useStripRange(host, laidOut, opening);
	const { pageCount, laidZoom, level, fitWidth, width, geometry, frame } = useStripGeometry(
		renderer,
		range,
		box,
		zoom,
		props.isCropped ? CROPPED_GUTTER : 0,
	);
	const [handle, setHandle] = useState<HeldStrip | null>(null);
	const { pages: pagesRef, ...stripZoom } = useStripZoom(host, handle, zoom, frame, laidZoom);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new zoom always brings a new geometry
	useLayoutEffect(() => {
		const was = laidOut.current;
		laidOut.current = geometry;
		if (!geometry || !host.current) return;
		const isNewZoom = stripZoom.onLayout(onFit);
		if (!handle)
			return setHandle(
				createHeldStrip(
					host.current,
					() => laidOut.current ?? NO_GEOMETRY,
					() => einkRef.current,
					stripZoom.laidLevel,
				),
			);
		if (isNewZoom || !was || was === geometry) return;
		const top = handle.lastTop();
		const kept = yOf(geometry, placeAt(was, top));
		if (Math.abs(kept - handle.viewport.scrollTop) >= 0.5) handle.scrollTo(kept);
	}, [geometry, handle]);
	useLayoutEffect(() => (handle ? onMount(handle) : undefined), [handle, onMount]);
	const detailOf = useStripDetail(renderer, host, pagesRef, geometry, laidZoom);

	useLayoutEffect(() => {
		if (geometry && handle) readRange();
	}, [geometry, handle, readRange]);

	const onShownPages = props.pins?.onShownPages;
	useLayoutEffect(() => {
		if (!onShownPages || !geometry) return;
		onShownPages(Array.from({ length: range.last - range.first + 1 }, (_, i) => range.first + i));
	}, [onShownPages, geometry, range.first, range.last]);
	useLayoutEffect(() => (onShownPages ? () => onShownPages([]) : undefined), [onShownPages]);

	const scheduler = useStripScheduler(renderer, range, fitWidth, level);
	const middleTap = useDoubleTap(onMiddleTap, isEink ? undefined : stripZoom.onDoubleTap);
	const taps = withWordPress(useStripTaps(isEink, middleTap, onStep, layers.tapAt), layers.press);
	const pointers = useStripDrawPointers(layers.draw ?? null, handle) ?? taps;
	const isMeasuring = useLate(geometry === null);
	const pages: number[] = [];
	if (geometry)
		for (let i = Math.max(0, range.first - 1); i <= Math.min(pageCount - 1, range.last + 1); i++)
			pages.push(i);
	return (
		<div
			ref={host}
			onScroll={() => {
				handle?.noteScroll();
				stripZoom.onScroll();
				readRange();
			}}
			// Zoomed, a diagonal drag pans both ways instead of snapping to one axis (Chromium only).
			className={`app-scroll relative min-h-0 flex-1 select-none ${isEink ? "overflow-y-hidden" : "overflow-y-auto overscroll-contain"} ${level > ZOOM_FIT ? "[scroll-axis-lock:none]" : ""}`}
			style={{
				overflowAnchor: "none",
				overflowX: level > ZOOM_FIT && !layers.draw ? "auto" : "hidden",
				touchAction: layers.draw ? "none" : "pan-x pan-y",
			}}
			data-zoom={Math.round(level * 100)}
			data-testid="reader-strip"
			data-page={range.first + 1}
			onDragStart={(event) => event.preventDefault()}
			onContextMenu={layers.onContextMenu}
			{...pointers}
		>
			{isMeasuring && <PageLoading />}
			{geometry && (
				<div
					ref={pagesRef}
					className="relative mx-auto"
					// No touch starts on a page, whose canvas a sharper draw swaps out mid-gesture.
					style={{ width, height: geometry.total, pointerEvents: "none" }}
				>
					{pages.map((index) => (
						<div key={index} className="absolute left-0" style={{ top: geometry.tops[index] }}>
							<PageFrame
								size={{ width, height: geometry.heights[index] }}
								state={scheduler?.state(index) ?? PENDING}
								label={pageLabel(index, renderer.pageCount)}
								isEink={isEink}
								isFlush
								spinsAtOnce
								look={look}
								onRetry={() => scheduler?.retry(index)}
								onReadAsText={props.onReadAsText ?? null}
								hasControls={layers.hasControls}
								details={detailOf(index)}
								overlay={layers.over(index)}
							/>
							{/* Muted grey shows on paper in every theme and page look; dashed, it reads as a cut, not a rule in the text. An overlay keeps the place. */}
							{props.isCropped && index > 0 && (
								<div
									aria-hidden
									className="absolute inset-x-0 top-0 border-muted-foreground/60 border-t border-dashed"
									data-page-break
								/>
							)}
						</div>
					))}
				</div>
			)}
			{geometry && props.end}
			{layers.bar}
		</div>
	);
}
