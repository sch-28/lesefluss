type Point = { x: number; y: number };

/** One pointer's press or move as the drawing sees it, in client px. */
export type DrawPress = Point & {
	id: number;
	type: string;
	button: number;
	width: number;
	height: number;
	time: number;
	/** The moves the browser coalesced into this one, oldest first. */
	trail?: readonly Point[];
};

/** Where the strokes go: `begin` false is a press off every page. */
export type StrokeSink = {
	begin(at: DrawPress): boolean;
	extend(at: DrawPress): void;
	end(at: DrawPress): void;
	cancel(): void;
};

/** A touch this large is a resting hand, not a finger. */
export const PALM_PX = 40;
/** A second finger this soon after a stroke began makes it a pinch. */
export const PINCH_GRACE_MS = 150;

/**
 * What a press does while drawing: `draw` is the stroke's, `view` pans or pinches the
 * page, `ignore` does nothing, and `pinch` hands the view a finger a stroke had taken.
 */
export type DrawDecision = "draw" | "view" | "ignore" | { pinchWith: Point & { id: number } };

export type DrawArbiter = ReturnType<typeof drawArbiter>;

/**
 * Who draws: a stylus once one is seen, and from then on a finger only pans; without one, one
 * finger draws and two pinch, a second finger soon after a stroke began taking the stroke back.
 * A mouse draws with its main button and pans with the middle one or with Space held.
 */
export function drawArbiter(sink: StrokeSink) {
	let hasPen = false;
	let isSpaceHeld = false;
	let stroke: { id: number; type: string; startedAt: number; last: Point } | null = null;
	const viewPointers = new Set<number>();
	const begin = (at: DrawPress): DrawDecision => {
		if (!sink.begin(at)) return "ignore";
		stroke = { id: at.id, type: at.type, startedAt: at.time, last: { x: at.x, y: at.y } };
		return "draw";
	};
	const toView = (id: number): DrawDecision => {
		viewPointers.add(id);
		return "view";
	};
	return {
		down(at: DrawPress): DrawDecision {
			if (at.type === "pen") {
				hasPen = true;
				if (stroke?.type === "pen") return "ignore";
				if (stroke) {
					sink.cancel();
					stroke = null;
				}
				return begin(at);
			}
			if (at.type === "mouse") {
				if (at.button === 1 || (at.button === 0 && isSpaceHeld)) return toView(at.id);
				if (at.button !== 0 || stroke) return "ignore";
				return begin(at);
			}
			if (at.width > PALM_PX || at.height > PALM_PX) return "ignore";
			if (stroke?.type === "pen") return "ignore";
			if (hasPen) return toView(at.id);
			if (stroke) {
				if (at.time - stroke.startedAt > PINCH_GRACE_MS) return "ignore";
				const first = stroke;
				sink.cancel();
				stroke = null;
				viewPointers.add(first.id);
				viewPointers.add(at.id);
				return { pinchWith: { id: first.id, ...first.last } };
			}
			if (viewPointers.size > 0) return toView(at.id);
			const decision = begin(at);
			return decision === "draw" ? decision : toView(at.id);
		},
		/** True when the move was the stroke's. */
		move(at: DrawPress): boolean {
			if (stroke?.id !== at.id) return false;
			stroke.last = { x: at.x, y: at.y };
			sink.extend(at);
			return true;
		},
		/** True when the stroke ended. */
		up(at: DrawPress): boolean {
			viewPointers.delete(at.id);
			if (stroke?.id !== at.id) return false;
			stroke = null;
			sink.end(at);
			return true;
		},
		/** True when the stroke was dropped. */
		cancel(id: number): boolean {
			viewPointers.delete(id);
			if (stroke?.id !== id) return false;
			stroke = null;
			sink.cancel();
			return true;
		},
		isStroking: () => stroke !== null,
		setSpaceHeld(isHeld: boolean) {
			isSpaceHeld = isHeld;
		},
		/** Drops a stroke under way, e.g. as the drawing ends. */
		drop() {
			if (stroke) sink.cancel();
			stroke = null;
			viewPointers.clear();
		},
	};
}

type PointerLike = {
	pointerId: number;
	pointerType: string;
	button: number;
	width: number;
	height: number;
	timeStamp: number;
	clientX: number;
	clientY: number;
	nativeEvent?: { getCoalescedEvents?: () => { clientX: number; clientY: number }[] };
	getCoalescedEvents?: () => { clientX: number; clientY: number }[];
};

export function drawPressOf(event: PointerLike): DrawPress {
	const native = event.nativeEvent ?? event;
	const coalesced = native.getCoalescedEvents?.() ?? [];
	return {
		id: event.pointerId,
		type: event.pointerType || "mouse",
		button: event.button,
		width: event.width || 0,
		height: event.height || 0,
		time: event.timeStamp,
		x: event.clientX,
		y: event.clientY,
		trail:
			coalesced.length > 1
				? coalesced.map((move) => ({ x: move.clientX, y: move.clientY }))
				: undefined,
	};
}
