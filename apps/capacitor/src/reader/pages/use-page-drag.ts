import type { PageTurnStyle } from "@lesefluss/core";
import { type CSSProperties, type RefObject, useEffect, useRef, useState } from "react";
import { clampDrag, dragLayers, releaseTurns, SETTLE_MS } from "@/pages/reader/drag-turn";
import type { Direction } from "./page-zoom";

/** A turn's drag from the page's pointers: `begin` is false where the page cannot follow. */
export type PageDragInput = {
	begin(side: 1 | -1): boolean;
	move(dx: number): void;
	end(dx: number, velocity: number): void;
	cancel(): void;
};

type Phase = "held" | "turning" | "back" | "turned";
type Held = {
	from: number;
	by: 1 | -1;
	to: number;
	way: 1 | -1;
	dx: number;
	width: number;
	phase: Phase;
};

// A turn the view never shows (refused upstream) lets go of the pages after this.
const TURNED_GIVE_UP_MS = 1_000;

/** Far enough for a centred page to leave the view, not the whole view: a narrow page on a wide window comes in at once. */
export const travelOf = (view: number, pageWidth: number | null) =>
	pageWidth ? Math.min(view, (view + pageWidth) / 2) : view;

/** One of the two pages a turn moves, placed `x` across. */
export const layerAt = (x: number, isTop: boolean, isMoving: boolean): CSSProperties => ({
	transform: `translateX(${x}px)`,
	transition: isMoving ? `transform ${SETTLE_MS}ms ease-out` : "none",
	zIndex: isTop ? 2 : 1,
});

/**
 * The page view's turn under the finger: the shown page and the one the turn goes to move as
 * `style` says, and only a completed turn calls `turn`, so a drag that slides back changes nothing.
 */
export function usePageDrag({
	style,
	index,
	direction,
	host,
	stepTo,
	turn,
	pageWidth,
}: {
	/** Null: no page follows the finger (animation off, e-ink). */
	style: PageTurnStyle | null;
	index: number;
	direction: Direction;
	host: RefObject<HTMLElement | null>;
	stepTo: (by: 1 | -1) => number;
	turn: (by: 1 | -1) => void;
	/** The shown page's width on screen; null before it is laid out. */
	pageWidth: number | null;
}) {
	const [drag, setDrag] = useState<Held | null>(null);
	const turnRef = useRef(turn);
	turnRef.current = turn;
	// Once the page shown is another (the turn landed, or a tap or key turned it), it shows alone.
	const shown = drag && index === drag.from ? drag : null;

	useEffect(() => {
		if (!drag) return;
		if (index !== drag.from) return setDrag(null);
		if (drag.phase === "held") return;
		const wait = drag.phase === "turned" ? TURNED_GIVE_UP_MS : SETTLE_MS;
		const timer = setTimeout(() => {
			if (drag.phase !== "turning") return setDrag(null);
			setDrag({ ...drag, phase: "turned" });
			turnRef.current(drag.by);
		}, wait);
		return () => clearTimeout(timer);
	}, [drag, index]);

	const settle = (turns: (held: Held) => boolean) =>
		setDrag((held) =>
			held?.phase === "held" ? { ...held, phase: turns(held) ? "turning" : "back" } : held,
		);
	const input: PageDragInput | undefined = style
		? {
				begin(side) {
					const by = (direction === "rtl" ? -side : side) as 1 | -1;
					const to = stepTo(by);
					const width = travelOf(host.current?.clientWidth ?? 0, pageWidth);
					if (drag || to === index || width <= 0) return false;
					setDrag({ from: index, by, to, way: side > 0 ? -1 : 1, dx: 0, width, phase: "held" });
					return true;
				},
				move: (dx) => setDrag((held) => (held?.phase === "held" ? { ...held, dx } : held)),
				end: (dx, velocity) =>
					settle((held) => releaseTurns(clampDrag(dx, held.way, held.width), velocity, held.width)),
				cancel: () => settle(() => false),
			}
		: undefined;

	const isActive = drag !== null;
	if (!shown || !style) return { input, isActive, to: null, page: undefined, neighbour: undefined };
	const { way, width, phase } = shown;
	const dx =
		phase === "held" ? clampDrag(shown.dx, way, width) : phase === "back" ? 0 : way * width;
	const layers = dragLayers(style, shown.by > 0, dx, width, way);
	const isMoving = phase !== "held";
	return {
		input,
		isActive,
		to: shown.to,
		page: layerAt(layers.leaving, layers.isLeavingOnTop, isMoving),
		neighbour: layerAt(layers.coming, !layers.isLeavingOnTop, isMoving),
	};
}
