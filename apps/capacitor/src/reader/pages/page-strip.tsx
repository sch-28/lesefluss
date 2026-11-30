import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PageLinkTarget } from "./page-content";
import { PageFrame } from "./page-frame";
import { pageLabel } from "./page-label";
import { linkLayerOf } from "./page-links";
import { PageLoading } from "./page-loading";
import { ORIGINAL_LOOK, type PageLook } from "./page-look";
import { type PinLayerInput, pinLayerOf } from "./page-pins";
import type { PageRenderer } from "./page-renderer";
import type { PageState } from "./render-scheduler";
import { placeAt, type StripGeometry, stripGeometry, yOf } from "./strip-geometry";
import { createStripHandle, type StripHandle } from "./strip-handle";
import { useBox } from "./use-box";
import { useLate } from "./use-late";
import { useStripScheduler } from "./use-strip-draw";
import { useStripSizes } from "./use-strip-sizes";
import { useStripTaps } from "./use-strip-taps";

/** A webtoon this wide reads well on a desktop; wider only blows its pixels up. */
export const STRIP_MAX_WIDTH = 800;
const PENDING: PageState = { status: "pending" };
const NO_GEOMETRY = stripGeometry([]);

type Range = { first: number; last: number; middle: number };

type Props = {
	renderer: PageRenderer;
	/** The page the strip opens at, measured first. */
	startPage: number;
	isEink: boolean;
	/** The strip is laid out and can scroll; returns the unmount. */
	onMount: (strip: StripHandle) => () => void;
	onMiddleTap: () => void;
	/** A tap on an outer third or a swipe on e-ink, where the strip moves a screen at a time. */
	onStep: (by: 1 | -1) => void;
	look?: PageLook;
	/** A tap on one of a page's links; without it links are not shown. */
	onLink?: (target: PageLinkTarget) => void;
	pins?: PinLayerInput | null;
	end?: ReactNode;
};

/**
 * Every page one under another as wide as the view allows, for webtoons. A page
 * not measured yet stands at the opening page's shape; when its size lands, the
 * place at the top is kept, as the strip's own scroll. Only pages near the
 * screen are drawn.
 */
export function PageStrip(props: Props) {
	const { renderer, startPage, isEink, onMount, onMiddleTap, onStep, look = ORIGINAL_LOOK } = props;
	const host = useRef<HTMLDivElement>(null);
	const links = linkLayerOf(renderer, props.onLink, host);
	const pins = pinLayerOf(props.pins, host);
	const tapAt = pins
		? (at: { x: number; y: number }) => pins.tapAt(at) || (links?.tapAt(at) ?? false)
		: links?.tapAt;
	const einkRef = useRef(isEink);
	einkRef.current = isEink;
	const box = useBox(host);
	const [opening] = useState(startPage);
	const sizes = useStripSizes(renderer, opening);
	const width = box ? Math.min(box.width, STRIP_MAX_WIDTH) : 0;
	const shape = sizes[opening] ?? sizes.find((size) => size !== null) ?? null;
	const geometry = useMemo(() => {
		if (!shape || width <= 0) return null;
		const estimate = (width * shape.height) / shape.width;
		return stripGeometry(
			sizes.map((size) => (size ? (width * size.height) / size.width : estimate)),
		);
	}, [sizes, shape, width]);

	const laidOut = useRef<StripGeometry | null>(null);
	const [handle, setHandle] = useState<StripHandle | null>(null);
	useLayoutEffect(() => {
		const was = laidOut.current;
		laidOut.current = geometry;
		if (!geometry || !host.current) return;
		if (!handle)
			return setHandle(
				createStripHandle(
					host.current,
					() => laidOut.current ?? NO_GEOMETRY,
					() => einkRef.current,
				),
			);
		if (!was || was === geometry) return;
		const top = handle.lastTop();
		const kept = yOf(geometry, placeAt(was, top));
		if (Math.abs(kept - handle.viewport.scrollTop) >= 0.5) handle.scrollTo(kept);
	}, [geometry, handle]);
	useLayoutEffect(() => (handle ? onMount(handle) : undefined), [handle, onMount]);

	const [range, setRange] = useState<Range>({ first: opening, last: opening, middle: opening });
	const readRange = useCallback(() => {
		const el = host.current;
		const shown = laidOut.current;
		if (!el || !shown) return;
		const at = (y: number) => placeAt(shown, y).page;
		const next = {
			first: at(el.scrollTop),
			last: at(el.scrollTop + Math.max(0, el.clientHeight - 1)),
			middle: at(el.scrollTop + el.clientHeight / 2),
		};
		setRange((was) =>
			was.first === next.first && was.last === next.last && was.middle === next.middle ? was : next,
		);
	}, []);
	useLayoutEffect(() => {
		if (geometry && handle) readRange();
	}, [geometry, handle, readRange]);

	const onShownPages = props.pins?.onShownPages;
	useLayoutEffect(() => {
		if (!onShownPages || !geometry) return;
		onShownPages(Array.from({ length: range.last - range.first + 1 }, (_, i) => range.first + i));
	}, [onShownPages, geometry, range.first, range.last]);
	useLayoutEffect(() => (onShownPages ? () => onShownPages([]) : undefined), [onShownPages]);

	const scheduler = useStripScheduler(renderer, range.middle, width);
	const taps = useStripTaps(isEink, onMiddleTap, onStep, tapAt);
	const isMeasuring = useLate(geometry === null);
	const pages: number[] = [];
	if (geometry)
		for (let i = Math.max(0, range.first - 1); i <= Math.min(sizes.length - 1, range.last + 1); i++)
			pages.push(i);
	return (
		<div
			ref={host}
			onScroll={() => {
				handle?.noteScroll();
				readRange();
			}}
			className={`relative min-h-0 flex-1 select-none ${isEink ? "overflow-y-hidden" : "overflow-y-auto overscroll-contain"}`}
			style={{ overflowAnchor: "none" }}
			data-testid="reader-strip"
			data-page={range.first + 1}
			onDragStart={(event) => event.preventDefault()}
			{...taps}
		>
			{isMeasuring && <PageLoading />}
			{geometry && (
				<div className="relative mx-auto" style={{ width, height: geometry.total }}>
					{pages.map((index) => (
						<div key={index} className="absolute left-0" style={{ top: geometry.tops[index] }}>
							<PageFrame
								size={{ width, height: geometry.heights[index] }}
								state={scheduler?.state(index) ?? PENDING}
								label={pageLabel(index, renderer.pageCount)}
								isEink={isEink}
								isFlush
								look={look}
								onRetry={() => scheduler?.retry(index)}
								onReadAsText={null}
								hasControls={!!links || !!pins}
								overlay={
									<>
										{links?.over(index)}
										{pins?.over(index)}
									</>
								}
							/>
						</div>
					))}
				</div>
			)}
			{geometry && props.end}
		</div>
	);
}
