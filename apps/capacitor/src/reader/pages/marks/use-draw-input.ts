import { type RefObject, useEffect, useMemo, useRef } from "react";
import { hasOpenOverlay } from "@/commands/guard";
import { type DrawArbiter, type DrawPress, drawArbiter } from "./draw-arbiter";
import { surfaceAt } from "./draw-surface";
import { beginGesture, type ToolGesture } from "./mark-tools";
import { useActiveDrawing } from "./page-drawing";

/** The `button` a pen reports when it touches with its eraser end (Pointer Events). */
const ERASER_BUTTON = 5;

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
	const isOpeningNote = useRef(false);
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
				// A press that closes an overlay draws nothing: another sheet still sliding out lets it reach the page.
				if (hasOpenOverlay()) return false;
				const host = root.current;
				const drawing = current.current;
				const under = host ? surfaceAt(host, at) : null;
				if (!under || !drawing) return false;
				const isEraserEnd = at.type === "pen" && at.button === ERASER_BUTTON;
				gesture = beginGesture(drawing, under, at, isEraserEnd ? "eraser" : undefined);
				// Live from the press on, so a key pressed before the first move turns no page under it.
				drawing.marks.setLive({ page: under.page, shape: null, hides: new Set() });
				return true;
			},
			extend: take,
			end(at) {
				take(at);
				const ended = gesture;
				clear();
				ended?.end();
				isOpeningNote.current = !!current.current?.marks.note();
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
		const onPress = () => {
			isOpeningNote.current = false;
		};
		// A touch's own mouse events follow its end: the one that opened a note would take its focus, and so close it.
		const keepFocus = (event: MouseEvent) => {
			if (!isOpeningNote.current) return;
			isOpeningNote.current = false;
			if (!(event.target instanceof HTMLTextAreaElement)) event.preventDefault();
		};
		window.addEventListener("pointerdown", onPress, true);
		window.addEventListener("mousedown", keepFocus, true);
		window.addEventListener("keydown", onDown);
		window.addEventListener("keyup", onUp);
		window.addEventListener("blur", onBlur);
		for (const type of ["touchstart", "touchmove", "wheel"])
			window.addEventListener(type, holdStill, still);
		return () => {
			for (const type of ["touchstart", "touchmove", "wheel"])
				window.removeEventListener(type, holdStill, still);
			window.removeEventListener("pointerdown", onPress, true);
			window.removeEventListener("mousedown", keepFocus, true);
			window.removeEventListener("keydown", onDown);
			window.removeEventListener("keyup", onUp);
			window.removeEventListener("blur", onBlur);
		};
	}, [arbiter, root]);
	return arbiter;
}
