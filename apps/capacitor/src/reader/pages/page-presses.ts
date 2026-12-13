import type { MouseEvent } from "react";

type Point = { x: number; y: number };
type TapAt = (at: Point) => boolean;

/** A long press is the page's own: the system's menu for it would cover the selection. */
function dropAnyMenu(event: MouseEvent<HTMLElement>) {
	event.preventDefault();
}

function dropTouchMenu(event: MouseEvent<HTMLElement>) {
	if ((event.nativeEvent as Partial<globalThis.PointerEvent>).pointerType !== "mouse")
		event.preventDefault();
}

/** Drawing takes every long press; selectable words take a finger's, leaving a mouse its menu. */
export const menuDropOf = (isDrawing: boolean, isSelecting: boolean) =>
	isDrawing ? dropAnyMenu : isSelecting ? dropTouchMenu : undefined;

/** The first of `taps` to act on a tap takes it; none given, there is no such tap. */
export function anyTapOf(...taps: (TapAt | undefined)[]): TapAt | undefined {
	const given = taps.filter((tap) => tap !== undefined);
	return given.length ? (at) => given.some((tap) => tap(at)) : undefined;
}
