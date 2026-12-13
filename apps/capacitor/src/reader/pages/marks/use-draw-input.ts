import {
	type PointerEvent as ReactPointerEvent,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
} from "react";
import { type DrawArbiter, type DrawPress, drawArbiter, drawPressOf } from "./draw-arbiter";
import { unitsAt } from "./mark-coords";
import { MAX_STROKE_POINTS } from "./mark-model";
import { useActiveDrawing } from "./page-drawing";
import { MARKS_SURFACE } from "./page-marks-layer";
import { simplifyStroke } from "./simplify";

type Point = { x: number; y: number };
type Stroke = { page: number; rect: DOMRect; points: Point[] };

/** A stroke stops growing here; what it kept is simplified down to `MAX_STROKE_POINTS` as it ends. */
const MAX_RAW_POINTS = MAX_STROKE_POINTS * 4;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** The drawn page under a client point, among the marks layers inside `root`. */
function surfaceAt(root: HTMLElement, at: Point): { page: number; rect: DOMRect } | null {
	for (const surface of root.querySelectorAll<SVGElement>(`[${MARKS_SURFACE}]`)) {
		const rect = surface.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) continue;
		if (at.x < rect.left || at.x > rect.right || at.y < rect.top || at.y > rect.bottom) continue;
		return { page: Number(surface.getAttribute(MARKS_SURFACE)), rect };
	}
	return null;
}

/**
 * The pointers of the pages inside `root` while drawing: who draws and who moves the view (see
 * `drawArbiter`), and the stroke under way, shown once a frame and kept simplified once it ends.
 * Null while the pages are not drawn on.
 */
export function useDrawInput(root: RefObject<HTMLElement | null>): DrawArbiter | null {
	const drawing = useActiveDrawing();
	const current = useRef(drawing);
	current.current = drawing;
	const isOn = drawing !== null;
	const arbiter = useMemo(() => {
		if (!isOn) return null;
		let stroke: Stroke | null = null;
		let frame = 0;
		const unitsOf = (at: Point, rect: DOMRect) => {
			const shown = {
				x: clamp01((at.x - rect.left) / rect.width),
				y: clamp01((at.y - rect.top) / rect.height),
			};
			const units = unitsAt(shown, current.current?.rotation ?? 0);
			return { x: Math.round(units.x), y: Math.round(units.y) };
		};
		const showLive = () => {
			frame = 0;
			const drawing = current.current;
			if (!stroke || !drawing) return;
			drawing.marks.setLive({
				page: stroke.page,
				style: drawing.style,
				pts: stroke.points.flatMap((point) => [point.x, point.y]),
			});
		};
		const take = (at: DrawPress) => {
			if (!stroke) return;
			if (stroke.points.length > MAX_RAW_POINTS) return;
			for (const point of at.trail ?? [at]) stroke.points.push(unitsOf(point, stroke.rect));
			if (!frame) frame = requestAnimationFrame(showLive);
		};
		const clear = () => {
			if (frame) cancelAnimationFrame(frame);
			frame = 0;
			stroke = null;
			current.current?.marks.setLive(null);
		};
		return drawArbiter({
			begin(at) {
				const host = root.current;
				const under = host ? surfaceAt(host, at) : null;
				if (!under) return false;
				stroke = { ...under, points: [] };
				take(at);
				return true;
			},
			extend: take,
			end(at) {
				take(at);
				const ended = stroke;
				clear();
				if (ended) current.current?.commit(ended.page, simplifyStroke(ended.points));
			},
			cancel: clear,
		});
	}, [isOn, root]);
	useEffect(() => () => arbiter?.drop(), [arbiter]);
	useEffect(() => {
		if (!arbiter) return;
		const isTyping = (event: KeyboardEvent) =>
			event.target instanceof HTMLElement &&
			(event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName));
		const onDown = (event: KeyboardEvent) => {
			if (event.code !== "Space" || isTyping(event)) return;
			if (!(event.target instanceof HTMLButtonElement)) event.preventDefault();
			arbiter.setSpaceHeld(true);
		};
		// The stroke maps to the page as it lay at its start: no pinch, palm or wheel moves it meanwhile.
		const holdStill = (event: Event) => {
			if (!arbiter.isStroking() || !root.current?.contains(event.target as Node)) return;
			event.stopPropagation();
			if (event.type === "wheel") event.preventDefault();
		};
		const still = { capture: true, passive: false };
		const onUp = (event: KeyboardEvent) => {
			if (event.code === "Space") arbiter.setSpaceHeld(false);
		};
		const onBlur = () => arbiter.setSpaceHeld(false);
		window.addEventListener("keydown", onDown);
		window.addEventListener("keyup", onUp);
		window.addEventListener("blur", onBlur);
		for (const type of ["touchstart", "touchmove", "wheel"])
			window.addEventListener(type, holdStill, still);
		return () => {
			for (const type of ["touchstart", "touchmove", "wheel"])
				window.removeEventListener(type, holdStill, still);
			window.removeEventListener("keydown", onDown);
			window.removeEventListener("keyup", onUp);
			window.removeEventListener("blur", onBlur);
		};
	}, [arbiter, root]);
	return arbiter;
}

/** A view's pointers while it only takes strokes: the strip, which cannot pan under them. */
export function strokeOnlyPointers(draw: DrawArbiter) {
	return {
		onPointerDown(event: ReactPointerEvent<HTMLElement>) {
			if (draw.down(drawPressOf(event)) !== "draw") return;
			try {
				event.currentTarget.setPointerCapture(event.pointerId);
			} catch {
				draw.cancel(event.pointerId);
			}
		},
		onPointerMove(event: ReactPointerEvent<HTMLElement>) {
			draw.move(drawPressOf(event));
		},
		onPointerUp(event: ReactPointerEvent<HTMLElement>) {
			draw.up(drawPressOf(event));
		},
		onPointerCancel(event: ReactPointerEvent<HTMLElement>) {
			draw.cancel(event.pointerId);
		},
	};
}
