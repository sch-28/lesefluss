import {
	type PointerEvent as ReactPointerEvent,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
} from "react";
import { isOnButton } from "../page-zones";
import { type DrawArbiter, type DrawPress, drawArbiter, drawPressOf } from "./draw-arbiter";
import { beginGesture, type DrawSurface, type ToolGesture } from "./mark-tools";
import { useActiveDrawing } from "./page-drawing";
import { MARKS_SURFACE } from "./page-marks-layer";

type Point = { x: number; y: number };

/** The drawn page under a client point, among the marks layers inside `root`. */
function surfaceAt(root: HTMLElement, at: Point): DrawSurface | null {
	for (const element of root.querySelectorAll(`[${MARKS_SURFACE}]`)) {
		const rect = element.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) continue;
		if (at.x < rect.left || at.x > rect.right || at.y < rect.top || at.y > rect.bottom) continue;
		return { page: Number(element.getAttribute(MARKS_SURFACE)), rect, element };
	}
	return null;
}

/**
 * The pointers of the pages inside `root` while drawing: who draws and who moves the view (see
 * `drawArbiter`), and the picked tool's press under way, shown once a frame and kept as it ends.
 * Null while the pages are not drawn on.
 */
export function useDrawInput(root: RefObject<HTMLElement | null>): DrawArbiter | null {
	const drawing = useActiveDrawing();
	const current = useRef(drawing);
	current.current = drawing;
	const isOn = drawing !== null;
	const arbiter = useMemo(() => {
		if (!isOn) return null;
		let gesture: ToolGesture | null = null;
		let frame = 0;
		const showLive = () => {
			frame = 0;
			gesture?.show();
		};
		const take = (at: DrawPress) => {
			if (!gesture) return;
			for (const point of at.trail ?? [at]) gesture.take(point);
			if (!frame) frame = requestAnimationFrame(showLive);
		};
		const clear = () => {
			if (frame) cancelAnimationFrame(frame);
			frame = 0;
			gesture = null;
			current.current?.marks.setLive(null);
		};
		return drawArbiter({
			begin(at) {
				const host = root.current;
				const drawing = current.current;
				const under = host ? surfaceAt(host, at) : null;
				if (!under || !drawing) return false;
				gesture = beginGesture(drawing, under, at);
				return true;
			},
			extend: take,
			end(at) {
				take(at);
				const ended = gesture;
				clear();
				ended?.end();
			},
			cancel() {
				gesture?.cancel();
				clear();
			},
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
			if (isOnButton(event)) return;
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
