import { type PageZoom, type Point, ZOOM_FIT, type ZoomFrame, zoomAt } from "./page-zoom";

const LINE_PX = 40;
const PAGE_PX = 800;
/** One wheel event zooms by at most this factor: a mouse tick sends 100 px or more. */
const WHEEL_STEP = 1.1;
const WHEEL_STEP_PX = 40;

type Wheel = Pick<WheelEvent, "deltaY" | "deltaMode">;

const wheelPx = ({ deltaY, deltaMode }: Wheel) =>
	deltaMode === 1 ? deltaY * LINE_PX : deltaMode === 2 ? deltaY * PAGE_PX : deltaY;

/**
 * A mouse wheel's notch, not a trackpad's pinch, which sends a stream of small pixel deltas. A
 * notch's zoom is the one asked for: settling it near fit would undo a 110 % step.
 */
export const isWheelStep = (wheel: Wheel) =>
	wheel.deltaMode !== 0 || Math.abs(wheel.deltaY) >= WHEEL_STEP_PX;

/**
 * Ctrl + wheel, a trackpad's pinch: zoomed at the pointer (`focal`, box px). A notch moves by
 * about 10 %, and a zoom that passes fit stops on it once.
 */
export function wheelZoom(state: PageZoom, frame: ZoomFrame, wheel: Wheel, focal: Point) {
	const factor = Math.min(WHEEL_STEP, Math.max(1 / WHEEL_STEP, Math.exp(-wheelPx(wheel) / 200)));
	const to = state.zoom * factor;
	const crossesFit = (state.zoom - ZOOM_FIT) * (to - ZOOM_FIT) < 0;
	const nearFit = isWheelStep(wheel) && Math.abs(to - ZOOM_FIT) < 0.005;
	return zoomAt(state, frame, crossesFit || nearFit ? ZOOM_FIT : to, focal);
}

/** `wheelZoom`, with `hold` told first where the zoom may settle once the wheel rests. */
export function heldWheelZoom(
	hold: { holdForWheel: (focal?: Point) => void } | undefined,
	...[state, frame, wheel, focal]: Parameters<typeof wheelZoom>
) {
	hold?.holdForWheel(isWheelStep(wheel) ? undefined : focal);
	return wheelZoom(state, frame, wheel, focal);
}
