import type { PageTurnStyle } from "@lesefluss/core";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { dragLayers, SETTLE_MS } from "@/pages/reader/drag-turn";
import type { Direction } from "./page-zoom";
import { layerAt, travelOf } from "./use-page-drag";

type Arrival = { from: number; by: 1 | -1; way: 1 | -1; width: number; isMoving: boolean };

/**
 * A turn by a tap, key or button, played in the turn style a drag uses: the page shown arrives as
 * the page left goes, from where a finger would have taken them. Only a step to the page beside
 * plays; a jump, or a turn a drag already moved, shows at once.
 */
export function usePageArrival({
	style,
	index,
	direction,
	host,
	stepTo,
	pageWidth,
	isDragging,
}: {
	style: PageTurnStyle | null;
	index: number;
	direction: Direction;
	host: RefObject<HTMLElement | null>;
	stepTo: (by: 1 | -1) => number;
	pageWidth: number | null;
	isDragging: boolean;
}) {
	const [arrival, setArrival] = useState<Arrival | null>(null);
	const before = useRef({ index, next: stepTo(1), back: stepTo(-1) });
	// biome-ignore lint/correctness/useExhaustiveDependencies: a change of page is the one trigger; the rest is read as it stands
	useLayoutEffect(() => {
		const was = before.current;
		before.current = { index, next: stepTo(1), back: stepTo(-1) };
		if (index === was.index) return;
		const by = index === was.next ? 1 : index === was.back ? -1 : 0;
		const width = travelOf(host.current?.clientWidth ?? 0, pageWidth);
		if (!style || isDragging || by === 0 || width <= 0) return setArrival(null);
		const side = direction === "rtl" ? -by : by;
		setArrival({ from: was.index, by, way: side > 0 ? -1 : 1, width, isMoving: false });
	}, [index]);

	useEffect(() => {
		if (!arrival) return;
		if (!arrival.isMoving) {
			// The start place is painted first, so the move from it is a transition, not a jump.
			const frame = requestAnimationFrame(() => setArrival({ ...arrival, isMoving: true }));
			return () => cancelAnimationFrame(frame);
		}
		const timer = setTimeout(() => setArrival(null), SETTLE_MS);
		return () => clearTimeout(timer);
	}, [arrival]);

	if (!arrival || !style) return null;
	const { from, by, way, width, isMoving } = arrival;
	const layers = dragLayers(style, by > 0, isMoving ? way * width : 0, width, way);
	return {
		other: from,
		page: layerAt(layers.coming, !layers.isLeavingOnTop, isMoving),
		neighbour: layerAt(layers.leaving, layers.isLeavingOnTop, isMoving),
	};
}
