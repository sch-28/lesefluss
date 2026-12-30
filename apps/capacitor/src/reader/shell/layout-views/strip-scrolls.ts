import type { NavigationSink } from "../../layouts/layout";
import { watchScrollPresses } from "../../layouts/scroll-presses";
import type { HeldStrip, StripHold } from "../../pages/strip-hold";
import { stripZoomInput } from "./strip-zoom-input";

/** A held strip (drawing) reads no place: its scrolls, wheel and keys report no move. */
export function stillWhileHeld(strip: StripHold, sink: { wheel(): void; key(): void }) {
	return {
		wheel: () => strip.isHeld() || sink.wheel(),
		key: () => strip.isHeld() || sink.key(),
	};
}

/**
 * The user's scrolls of a mounted strip, told to `sink`: the strip's own scroll, a sideways pan and a
 * scroll while drawing holds the strip are none. A hold that begins mid-glide drops the glide
 * unsaved (LESE-413.11). Returns the stop.
 */
export function watchStripScrolls(
	handle: HeldStrip,
	sink: NavigationSink,
	on: { scrolled(): void; ended(): void; dropped(): void },
) {
	const { viewport } = handle;
	let moving = false;
	let restedTop: number | null = null;
	const zoomInput = stripZoomInput(viewport, stillWhileHeld(handle, sink));
	const onScroll = () => {
		if (handle.isHeld() || zoomInput.isPan()) return;
		if (handle.isOwnScroll()) {
			restedTop = null;
			return;
		}
		handle.clearOwn();
		if (viewport.scrollTop === restedTop) return;
		restedTop = null;
		moving = true;
		sink.scroll();
		presses.scrolled();
		on.scrolled();
	};
	const onScrollEnd = () => {
		if (handle.isHeld()) return;
		// A size landing during the user's scroll ends on the strip's own top; the user's scroll still settles.
		const own = handle.isOwnScroll() && !moving;
		presses.scrollEnded(own);
		if (!moving && zoomInput.endsPan()) return;
		handle.clearOwn();
		restedTop = own ? null : viewport.scrollTop;
		if (own) return void sink.rested();
		moving = false;
		sink.scrollEnd(viewport.scrollTop);
		on.ended();
	};
	const presses = watchScrollPresses(viewport, {
		press: () => sink.press(),
		release: () => sink.release(),
		isScrolling: () => moving,
		endScroll: onScrollEnd,
	});
	const stopHold = handle.onHold({
		hold() {
			if (!moving) return;
			moving = false;
			on.dropped();
		},
	});
	viewport.addEventListener("scroll", onScroll, { passive: true });
	viewport.addEventListener("scrollend", onScrollEnd);
	return () => {
		stopHold();
		presses.destroy();
		viewport.removeEventListener("scroll", onScroll);
		viewport.removeEventListener("scrollend", onScrollEnd);
		zoomInput.destroy();
	};
}
