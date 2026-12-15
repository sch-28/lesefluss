import type { PointerEvent } from "react";
import { pagePressesOnly } from "./bar-presses";
import { isOnButton } from "./page-zones";
import type { WordPress } from "./use-word-press";

type Handler = (event: PointerEvent<HTMLElement>) => void;
type Handlers = {
	onPointerDown: Handler;
	onPointerMove: Handler;
	onPointerUp: Handler;
	onPointerCancel: Handler;
};

const pointOf = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY });

/** The strip's pointers with its words first: a move or release they take neither scrolls nor taps. */
export function withWordPress(handlers: Handlers, words: WordPress): Handlers {
	return pagePressesOnly<PointerEvent<HTMLElement>, Handlers>({
		onPointerDown(event) {
			if (!event.isPrimary) words.cancel();
			else if (event.button === 0 && !isOnButton(event))
				words.down(pointOf(event), event.pointerType);
			handlers.onPointerDown(event);
		},
		onPointerMove(event) {
			if (!event.isPrimary || !words.move(pointOf(event))) handlers.onPointerMove(event);
		},
		onPointerUp(event) {
			if (event.isPrimary && words.up(pointOf(event), event.timeStamp))
				handlers.onPointerCancel(event);
			else handlers.onPointerUp(event);
		},
		onPointerCancel(event) {
			words.cancel();
			handlers.onPointerCancel(event);
		},
	});
}
