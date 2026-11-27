import { IconButton } from "@lesefluss/ui/icon-button";
import { ChevronLeft, ChevronRight, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { announce } from "@/pages/reader/reader-announcer";
import type { PageFit } from "@/services/page-fit";
import { HereMark, type HereWord } from "./here-mark";
import { PageFrame } from "./page-frame";
import type { PageAction } from "./page-gestures";
import { pageLabel } from "./page-label";
import type { PageRenderer } from "./page-renderer";
import { atStart, type Direction, FIT_ZOOM, offsetOf } from "./page-zoom";
import { type PageZoomStore, usePageZoom } from "./page-zoom-store";
import { useBox } from "./use-box";
import { useLate } from "./use-late";
import { usePageDraw } from "./use-page-draw";
import { usePagePointers } from "./use-page-pointers";

/** A zoom is drawn sharp once it has rested this long; meanwhile the last bitmap stretches. */
const SHARPEN_MS = 150;

type Props = {
	renderer: PageRenderer;
	index: number;
	/** The user asked for page `to`; the view shows it once `index` follows. */
	onTurn: (to: number) => void;
	onMiddleTap: () => void;
	/** Null for a book without text. */
	onReadAsText: (() => void) | null;
	isEink: boolean;
	/** The saved word on this page, marked for a moment when the page opens for it. */
	here?: HereWord | null;
	zoom: PageZoomStore;
	fit: PageFit;
	direction?: Direction;
};

/**
 * One page at its fit, zoomable and pannable; taps on the outer thirds and swipes turn it, on a
 * zoomed page once it has nothing more to show that way.
 */
export function PageView(props: Props) {
	const { renderer, index, onTurn, onMiddleTap, onReadAsText, isEink, here = null } = props;
	const { zoom, fit, direction = "ltr" } = props;
	const host = useRef<HTMLDivElement>(null);
	const stage = useRef<HTMLDivElement>(null);
	const box = useBox(host);
	const zoomed = usePageZoom(zoom);
	const sharpAt = useSettled(zoomed.zoom, SHARPEN_MS);
	const { fitted, state, retry } = usePageDraw(renderer, index, box, { fit, zoom: sharpAt });
	const isMeasuring = useLate(box !== null && fitted === null);
	const frame = useMemo(() => (fitted && box ? { base: fitted, box } : null), [fitted, box]);
	zoom.setFrame(frame);
	const last = renderer.pageCount - 1;
	const turn = (by: 1 | -1) => {
		const to = Math.min(last, Math.max(0, index + by));
		if (to !== index) onTurn(to);
	};
	const onAction = (action: PageAction) => {
		if (action.kind === "turn") turn(action.by);
		else if (action.kind === "bars") onMiddleTap();
		else if (action.kind === "move") zoom.set(action.to);
	};
	const pointers = usePagePointers({ host, stage, zoom, direction, isEink, onAction });
	useEffect(() => zoom.set(FIT_ZOOM), [zoom, fit]);
	const label = pageLabel(index, renderer.pageCount);
	const shownRef = useRef(index);
	useEffect(() => {
		if (shownRef.current === index) return;
		shownRef.current = index;
		zoom.set(atStart(zoom.get(), direction));
		announce(label);
	}, [index, label, zoom, direction]);
	const offset = frame ? offsetOf(zoomed, frame) : { x: 0, y: 0 };
	const ltr = direction === "ltr";
	return (
		<div
			ref={host}
			className="relative flex min-h-0 flex-1 touch-none select-none overflow-hidden px-4 py-3"
			data-testid="labs-reader-pages"
			data-page={index + 1}
			data-zoom={Math.round(zoomed.zoom * 100)}
			{...pointers}
			onDragStart={(event) => event.preventDefault()}
		>
			<div ref={stage} className="relative size-full">
				{isMeasuring && (
					<div className="absolute inset-0 flex items-center justify-center">
						<LoaderCircle
							aria-label="Loading page"
							className="size-8 animate-spin text-muted-foreground"
						/>
					</div>
				)}
				{fitted && (
					<div className="absolute" style={{ left: offset.x, top: offset.y }}>
						<PageFrame
							key={index}
							size={{ width: fitted.width * zoomed.zoom, height: fitted.height * zoomed.zoom }}
							state={state}
							label={label}
							isEink={isEink}
							onRetry={retry}
							onReadAsText={onReadAsText}
							overlay={here && <HereMark renderer={renderer} index={index} here={here} />}
						/>
					</div>
				)}
			</div>
			<TurnButton side="previous" isLeft={ltr} disabled={index <= 0} onClick={() => turn(-1)} />
			<TurnButton side="next" isLeft={!ltr} disabled={index >= last} onClick={() => turn(1)} />
		</div>
	);
}

/** Visible with a mouse; on touch the outer thirds turn, so the buttons stay for TalkBack only. */
function TurnButton({
	side,
	isLeft,
	disabled,
	onClick,
}: {
	side: "previous" | "next";
	isLeft: boolean;
	disabled: boolean;
	onClick: () => void;
}) {
	const Icon = isLeft ? ChevronLeft : ChevronRight;
	return (
		<IconButton
			aria-label={side === "previous" ? "Previous page" : "Next page"}
			title={side === "previous" ? "Previous page" : "Next page"}
			disabled={disabled}
			onClick={onClick}
			className={`absolute top-1/2 -translate-y-1/2 ${isLeft ? "left-1" : "right-1"} pointer-coarse:sr-only`}
		>
			<Icon />
		</IconButton>
	);
}

function useSettled<T>(value: T, ms: number): T {
	const [settled, setSettled] = useState(value);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(value), ms);
		return () => clearTimeout(timer);
	}, [value, ms]);
	return settled;
}
