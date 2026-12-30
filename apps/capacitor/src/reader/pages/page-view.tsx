import type { PageTurnStyle } from "@lesefluss/core";
import { useEffect, useRef } from "react";
import { announce } from "@/pages/reader/reader-announcer";
import type { PageFit } from "@/services/page-fit";
import { pagePressesOnly } from "./bar-presses";
import type { HereWord } from "./here-mark";
import type { SpreadPlan } from "./layout/spread-plan";
import type { PageLinkTarget } from "./page-content";
import { PageDragLayer } from "./page-drag-layer";
import { PageFrame } from "./page-frame";
import type { PageAction } from "./page-gestures";
import { pageLabel } from "./page-label";
import { usePageLayers } from "./page-layers";
import { PageLoading } from "./page-loading";
import type { PageLook } from "./page-look";
import type { PinLayerInput } from "./page-pins";
import type { PageRenderer } from "./page-renderer";
import type { PageText } from "./page-text";
import { atStart, type Direction, FIT_ZOOM, offsetOf, ZOOM_FIT } from "./page-zoom";
import { type PageZoomStore, usePageZoom } from "./page-zoom-store";
import { useRememberedZoom } from "./remembered-zoom";
import { TurnButton } from "./turn-button";
import { useBox } from "./use-box";
import { useLaidZoom } from "./use-laid-zoom";
import { useLate } from "./use-late";
import { usePageArrival } from "./use-page-arrival";
import { usePageDrag } from "./use-page-drag";
import { usePageDraw } from "./use-page-draw";
import { usePagePointers } from "./use-page-pointers";
import { type SpreadOptions, useShownSpread } from "./use-spreads";
import { useViewDetail } from "./use-view-detail";
import { useZoomFrame } from "./use-zoom-frame";

type Props = {
	renderer: PageRenderer;
	index: number;
	/** The user asked for page `to`; the view shows it once `index` follows. */
	onTurn: (to: number) => void;
	/** A turn on from the last page; while set, the last page's next control stays on. */
	onPastEnd?: () => void;
	onMiddleTap: () => void;
	/** Null for a book without text. */
	onReadAsText: (() => void) | null;
	isEink: boolean;
	/** The saved word on this page, marked for a moment when the page opens for it. */
	here?: HereWord | null;
	zoom: PageZoomStore;
	fit: PageFit;
	look?: PageLook;
	direction?: Direction;
	/** Double page's options; null or absent for one page at a time. */
	spreads?: SpreadOptions | null;
	/** The spreads in use, null while single pages show, and the shown spread's width at fit. */
	onPlan?: (plan: SpreadPlan | null, widthPx: number | null) => void;
	/** A tap on one of the page's links; without it links are not shown. */
	onLink?: (target: PageLinkTarget) => void;
	pins?: PinLayerInput | null;
	/** The pages' words, for a PDF with text: they can be selected. */
	text?: PageText | null;
	/** How a dragged page follows the finger; null or absent: a swipe turns on release. */
	turnStyle?: PageTurnStyle | null;
};

/**
 * One page, or a spread of two, at its fit, zoomable and pannable; taps on the outer thirds and
 * swipes turn it, on a zoomed page once it has nothing more to show that way. A spread shows the
 * spread `index` is on; a turn goes to the page the next spread stores.
 */
export function PageView(props: Props) {
	const { renderer, index, onTurn, onPastEnd, onMiddleTap, onReadAsText, isEink } = props;
	const { here = null, zoom, fit, look, direction = "ltr", spreads = null, onPlan, onLink } = props;
	const host = useRef<HTMLDivElement>(null);
	const stage = useRef<HTMLDivElement>(null);
	const layers = usePageLayers(stage, renderer, { onLink, pins: props.pins, text: props.text });
	const box = useBox(host);
	const zoomed = usePageZoom(zoom);
	useRememberedZoom(zoom);
	const laid = useLaidZoom(zoom, { opensAtFit: false });
	const sharpAt = laid.level;
	const shown = useShownSpread(renderer, index, spreads, direction, box);
	const { plan, spread, around, onScreen, stepTo, label } = shown;
	const { fitted, parts, stateOf, stateAt, retry } = usePageDraw(renderer, onScreen, around, box, {
		fit,
		zoom: sharpAt,
	});
	const spreadWidth = plan && fitted ? Math.round(fitted.width) : null;
	useEffect(() => onPlan?.(plan, spreadWidth), [plan, spreadWidth, onPlan]);
	const isMeasuring = useLate(box !== null && fitted === null);
	const frame = useZoomFrame(zoom, host, fitted, box);
	const detailOf = useViewDetail(renderer, parts, frame, zoomed, laid);
	const turn = (by: 1 | -1) => {
		const to = stepTo(by);
		if (to !== index) onTurn(to);
		else if (by > 0) onPastEnd?.();
	};
	const onAction = (action: PageAction) => {
		if (action.kind === "turn") turn(action.by);
		else if (action.kind === "bars") onMiddleTap();
		else if (action.kind === "move") zoom.set(action.to);
	};
	const drag = usePageDrag({
		style: props.turnStyle ?? null,
		index,
		direction,
		host,
		stepTo,
		turn: (by) => onTurn(stepTo(by)),
		pageWidth: fitted ? fitted.width * zoomed.zoom : null,
	});
	const arrival = usePageArrival({
		// A stroke maps to the page where it lies: one still sliding in would lose it.
		style: layers.draw ? null : (props.turnStyle ?? null),
		index,
		direction,
		host,
		stepTo,
		pageWidth: fitted ? fitted.width * zoomed.zoom : null,
		isDragging: drag.isActive,
	});
	const besidePage = drag.to ?? arrival?.other ?? null;
	const beside = besidePage === null ? null : plan ? plan.spreadOf(besidePage) : [besidePage];
	const besideStyle = drag.neighbour ?? arrival?.neighbour;
	const pointers = pagePressesOnly(
		usePagePointers({
			host,
			stage,
			zoom,
			hold: laid,
			direction,
			isEink,
			onAction,
			onTapAt: layers.tapAt,
			drag: layers.draw ? undefined : drag.input,
			words: layers.press,
			draw: layers.draw,
		}),
	);
	// A page wider than the view at fit (Height, Original) opens at the side a reader starts from.
	// The view opens at the book's remembered level; a new fit, direction or renderer starts at fit.
	const hasOpened = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: fit and renderer are what start the page at fit again
	useEffect(() => {
		const level = hasOpened.current ? ZOOM_FIT : zoom.opening();
		hasOpened.current = true;
		zoom.set(atStart({ ...FIT_ZOOM, zoom: level }, direction));
	}, [zoom, fit, direction, renderer]);
	const shownRef = useRef(index);
	useEffect(() => {
		if (shownRef.current === index) return;
		shownRef.current = index;
		zoom.set(atStart(zoom.get(), direction));
		announce(label);
	}, [index, label, zoom, direction]);
	const offset = frame ? offsetOf(zoomed, frame) : { x: 0, y: 0 };
	const placed = `translate(${offset.x}px, ${offset.y}px) scale(${zoomed.zoom / sharpAt})`;
	const ltr = direction === "ltr";
	return (
		<div
			ref={host}
			className="relative flex min-h-0 flex-1 touch-none select-none overflow-clip px-4 py-3"
			data-testid="reader-pages"
			data-page={index + 1}
			data-spread={spread.length > 1 ? spread.map((page) => page + 1).join("-") : undefined}
			data-zoom={Math.round(zoomed.zoom * 100)}
			{...pointers}
			onDragStart={(event) => event.preventDefault()}
			onContextMenu={layers.onContextMenu}
		>
			{beside && box && besideStyle && (
				<PageDragLayer
					renderer={renderer}
					pages={ltr ? beside : [...beside].reverse()}
					box={box}
					fit={fit}
					style={besideStyle}
					stateAt={stateAt}
					isEink={isEink}
					look={look}
				/>
			)}
			<div ref={stage} className="relative size-full" style={drag.page ?? arrival?.page}>
				{isMeasuring && <PageLoading />}
				{fitted && (
					<div className="absolute top-0 left-0 flex origin-top-left" style={{ transform: placed }}>
						{parts.map((part) => (
							<PageFrame
								key={part.index}
								size={{ width: part.width * sharpAt, height: part.height * sharpAt }}
								state={stateOf(part.index)}
								label={parts.length > 1 ? pageLabel(part.index, renderer.pageCount) : label}
								isEink={isEink}
								look={look}
								onRetry={() => retry(part.index)}
								onReadAsText={onReadAsText}
								hasControls={layers.hasControls}
								details={detailOf(part.index)}
								overlay={layers.over(part.index, part.index === index ? here : null)}
							/>
						))}
					</div>
				)}
			</div>
			<TurnButton
				side="previous"
				isLeft={ltr}
				disabled={stepTo(-1) === index}
				onClick={() => turn(-1)}
				isHidden={!!layers.draw}
			/>
			<TurnButton
				side="next"
				isLeft={!ltr}
				disabled={stepTo(1) === index && !onPastEnd}
				onClick={() => turn(1)}
				isHidden={!!layers.draw}
			/>
			{layers.bar}
		</div>
	);
}
