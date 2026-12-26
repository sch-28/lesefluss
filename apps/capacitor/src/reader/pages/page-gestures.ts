import { tapTurn } from "@/utils/tap-zones";
import type { gestureOf } from "./page-zones";
import { type Direction, isAtEdge, type PageZoom, tapStep, type ZoomFrame } from "./page-zoom";

export type PageAction =
	| { kind: "none" }
	| { kind: "bars" }
	| { kind: "turn"; by: 1 | -1 }
	| { kind: "move"; to: PageZoom };

/** What the page looked like when the press began. */
export type PressContext = {
	zoom: PageZoom;
	/** Null until the page is measured. */
	frame: ZoomFrame | null;
	direction: Direction;
	tapZones?: import("@lesefluss/core").TapZonePreset;
	/** The press caught a page still gliding from a fling. */
	stoppedFling: boolean;
	/** Whether the page could pan no further toward each side as the press began. */
	edges: { back: boolean; forward: boolean };
};

export const edgesOf = (zoom: PageZoom, frame: ZoomFrame | null, direction: Direction) => ({
	back: !frame || isAtEdge(zoom, frame, -1, direction),
	forward: !frame || isAtEdge(zoom, frame, 1, direction),
});

const NONE: PageAction = { kind: "none" };

/**
 * What a finished press does to the page: a middle tap toggles the bars; a side tap pans a zoomed
 * page on before it turns; a swipe turns only from a page that was already at that edge, else the
 * drag was a pan. A tap that stopped a fling does nothing.
 */
export function gestureToAction(
	gesture: ReturnType<typeof gestureOf>,
	press: PressContext,
): PageAction {
	if (!gesture) return NONE;
	const reading = (by: 1 | -1) => (press.direction === "rtl" ? (-by as 1 | -1) : by);
	if (gesture.kind === "swipe") {
		const by = reading(gesture.direction);
		return (by === 1 ? press.edges.forward : press.edges.back) ? { kind: "turn", by } : NONE;
	}
	if (press.stoppedFling) return NONE;
	if (gesture.zone === 0) return { kind: "bars" };
	const by = tapTurn(gesture.zone, press.direction === "rtl", press.tapZones);
	const step = press.frame && tapStep(press.zoom, press.frame, by, press.direction);
	return step ? { kind: "move", to: step } : { kind: "turn", by };
}

/** The side (1: the finger moves left) a sideways drag turns toward, if the page sat at that edge as the press began. */
export function dragTurnSide(dx: number, dy: number, press: PressContext): 1 | -1 | null {
	if (Math.abs(dx) <= 2 * Math.abs(dy)) return null;
	const side = dx < 0 ? 1 : -1;
	const by = press.direction === "rtl" ? -side : side;
	return (by === 1 ? press.edges.forward : press.edges.back) ? side : null;
}
