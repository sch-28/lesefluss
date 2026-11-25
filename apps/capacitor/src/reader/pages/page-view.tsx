import { IconButton } from "@lesefluss/ui/icon-button";
import { ChevronLeft, ChevronRight, LoaderCircle } from "lucide-react";
import {
	type PointerEvent,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { announce } from "@/pages/reader/reader-announcer";
import { PageFrame } from "./page-frame";
import { pageLabel } from "./page-label";
import type { PageRenderer, PageSize } from "./page-renderer";
import { gestureOf } from "./page-zones";
import { useLate } from "./use-late";
import { usePageDraw } from "./use-page-draw";

type Props = {
	renderer: PageRenderer;
	index: number;
	/** The user asked for page `to`; the view shows it once `index` follows. */
	onTurn: (to: number) => void;
	onMiddleTap: () => void;
	/** Null for a book without text. */
	onReadAsText: (() => void) | null;
	isEink: boolean;
};

/** One page fitted whole into the view; taps on the outer thirds and swipes turn it. */
export function PageView({ renderer, index, onTurn, onMiddleTap, onReadAsText, isEink }: Props) {
	const host = useRef<HTMLDivElement>(null);
	const box = useBox(host);
	const { fitted, state, retry } = usePageDraw(renderer, index, box);
	const isMeasuring = useLate(box !== null && fitted === null);
	const press = useRef<{ x: number; y: number; id: number } | null>(null);
	const last = renderer.pageCount - 1;
	const turn = (by: 1 | -1) => {
		const to = Math.min(last, Math.max(0, index + by));
		if (to !== index) onTurn(to);
	};
	const isOnControl = (event: PointerEvent) =>
		event.target instanceof Element && event.target.closest("button") !== null;
	const onPointerDown = (event: PointerEvent) => {
		if (!event.isPrimary || event.button !== 0 || isOnControl(event)) return;
		press.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
	};
	const onPointerUp = (event: PointerEvent) => {
		const start = press.current;
		press.current = null;
		if (!start || start.id !== event.pointerId || !host.current) return;
		const gesture = gestureOf(host.current.getBoundingClientRect(), start, {
			x: event.clientX,
			y: event.clientY,
		});
		if (gesture?.kind === "swipe") turn(gesture.direction);
		else if (gesture?.kind === "tap") gesture.zone === 0 ? onMiddleTap() : turn(gesture.zone);
	};
	const label = pageLabel(index, renderer.pageCount);
	const shownRef = useRef(index);
	useEffect(() => {
		if (shownRef.current === index) return;
		shownRef.current = index;
		announce(label);
	}, [index, label]);
	return (
		<div
			ref={host}
			className="relative flex min-h-0 flex-1 touch-pan-y select-none items-center justify-center overflow-hidden px-4 py-3"
			data-testid="labs-reader-pages"
			data-page={index + 1}
			onPointerDown={onPointerDown}
			onPointerUp={onPointerUp}
			onPointerCancel={() => {
				press.current = null;
			}}
			onDragStart={(event) => event.preventDefault()}
		>
			{isMeasuring && (
				<LoaderCircle
					aria-label="Loading page"
					className="size-8 animate-spin text-muted-foreground"
				/>
			)}
			{fitted && (
				<PageFrame
					key={index}
					size={fitted}
					state={state}
					label={label}
					isEink={isEink}
					onRetry={retry}
					onReadAsText={onReadAsText}
				/>
			)}
			<TurnButton side="previous" disabled={index <= 0} onClick={() => turn(-1)} />
			<TurnButton side="next" disabled={index >= last} onClick={() => turn(1)} />
		</div>
	);
}

/** Visible with a mouse; on touch the outer thirds turn, so the buttons stay for TalkBack only. */
function TurnButton({
	side,
	disabled,
	onClick,
}: {
	side: "previous" | "next";
	disabled: boolean;
	onClick: () => void;
}) {
	const Icon = side === "previous" ? ChevronLeft : ChevronRight;
	return (
		<IconButton
			aria-label={side === "previous" ? "Previous page" : "Next page"}
			title={side === "previous" ? "Previous page" : "Next page"}
			disabled={disabled}
			onClick={onClick}
			className={`absolute top-1/2 -translate-y-1/2 ${side === "previous" ? "left-1" : "right-1"} pointer-coarse:sr-only`}
		>
			<Icon />
		</IconButton>
	);
}

/** The view's inner box in CSS px, the padding off; null until laid out. */
function useBox(ref: RefObject<HTMLElement | null>) {
	const [box, setBox] = useState<PageSize | null>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const read = () => {
			const style = getComputedStyle(el);
			const px = (value: string) => Number.parseFloat(value) || 0;
			const width = el.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
			const height = el.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
			setBox((was) =>
				was && was.width === width && was.height === height ? was : { width, height },
			);
		};
		read();
		const observer = new ResizeObserver(read);
		observer.observe(el);
		return () => observer.disconnect();
	}, [ref]);
	return box;
}
