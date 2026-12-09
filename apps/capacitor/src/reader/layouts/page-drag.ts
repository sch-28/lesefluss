import type { PageTurnStyle } from "@lesefluss/core";
import { clampDrag, dragLayers, releaseTurns, SETTLE_MS } from "@/pages/reader/drag-turn";

export type DragTurn = {
	/** The finger is `dx` px from where the drag locked. */
	move(dx: number): void;
	/** Let go: turns past a third or on a flick, else slides back. */
	release(dx: number, velocity: number): void;
	/** Slides back, as a cancelled touch. */
	cancel(): void;
	/** Turns all the way, as a tap or key does. */
	play(): void;
	/**
	 * "land": ends it at once where it was going (a held page stays); "released": the same, but a
	 * page still held carries on; "drop": ends it as the pages lie, for a jump or teardown.
	 */
	abort(how: "land" | "released" | "drop"): void;
};

type Deps = {
	view: HTMLElement;
	clip: HTMLElement;
	style: PageTurnStyle;
	/** The way the finger moves: -1 left, 1 right. */
	way: 1 | -1;
	isForward: boolean;
	/** Turns without telling the sink: to copy the page coming in, and before a completed turn's report. */
	turnQuietly(): boolean;
	turnBackQuietly(): void;
	/** The turn completed: the sink hears of it as of any turn. */
	report(): void;
	onEnd(): void;
};

/**
 * A page turn held by the finger. The clip stays on its page and moves as the page being left,
 * its highlights on; the page coming in is a copy, taken by a quiet turn there and back, that
 * carries none (CSS highlights live on the original ranges only). The clip turns on release.
 */
export function beginPageDrag(deps: Deps): DragTurn | null {
	const { view, clip, style, way, isForward } = deps;
	const column = view.clientWidth;
	// The view is the text column, centred in the reader: a page leaves the screen past its margin too.
	const width = Math.max(column, ((view.parentElement?.clientWidth ?? 0) + column) / 2);
	if (column <= 0) return null;
	if (!deps.turnQuietly()) return null;
	const scrolled = clip.scrollLeft;
	const shot = clip.cloneNode(true) as HTMLElement;
	for (const el of shot.querySelectorAll(".lf-chunk[hidden]")) el.remove();
	for (const el of shot.querySelectorAll("[id]")) el.removeAttribute("id");
	deps.turnBackQuietly();
	shot.classList.add("lf-pages-shot");
	shot.setAttribute("aria-hidden", "true");
	shot.inert = true;
	Object.assign(shot.style, {
		position: "absolute",
		left: `${clip.offsetLeft}px`,
		top: `${clip.offsetTop}px`,
		width: `${clip.offsetWidth}px`,
		height: `${clip.offsetHeight}px`,
	});
	view.append(shot);
	shot.scrollLeft = scrolled;
	view.dataset.dragging = "";

	const place = (dx: number, animate: boolean) => {
		const layers = dragLayers(style, isForward, clampDrag(dx, way, width), width, way);
		const transition = animate ? `transform ${SETTLE_MS}ms ease-out` : "none";
		shot.style.transition = transition;
		clip.style.transition = transition;
		clip.style.transform = `translateX(${layers.leaving}px)`;
		shot.style.transform = `translateX(${layers.coming}px)`;
		clip.style.zIndex = layers.isLeavingOnTop ? "2" : "1";
		shot.style.zIndex = layers.isLeavingOnTop ? "1" : "2";
		const isPage = style === "page";
		clip.toggleAttribute("data-top", isPage && layers.isLeavingOnTop);
		shot.toggleAttribute("data-top", isPage && !layers.isLeavingOnTop);
	};
	let timer: ReturnType<typeof setTimeout> | undefined;
	let isDone = false;
	const clear = () => {
		clearTimeout(timer);
		shot.remove();
		Object.assign(clip.style, { transform: "", transition: "", zIndex: "" });
		clip.removeAttribute("data-top");
		delete view.dataset.dragging;
		deps.onEnd();
	};
	let turns = false;
	const land = () => {
		clear();
		if (!turns) return;
		deps.turnQuietly();
		deps.report();
	};
	const finish = (doesTurn: boolean) => {
		if (isDone) return;
		isDone = true;
		turns = doesTurn;
		// Lays out the start place first, so a turn played from rest slides rather than jumps.
		void clip.offsetWidth;
		place(turns ? way * width : 0, true);
		timer = setTimeout(land, SETTLE_MS);
	};
	place(0, false);
	return {
		move: (dx) => {
			if (!isDone) place(dx, false);
		},
		release: (dx, velocity) => finish(releaseTurns(clampDrag(dx, way, width), velocity, width)),
		cancel: () => finish(false),
		play: () => finish(true),
		abort: (how) => {
			if (how === "released" && !isDone) return;
			isDone = true;
			if (how === "drop") clear();
			else land();
		},
	};
}

/** One drag at a time for a page layout; `turn` with `quiet` set moves the pages without a word to the sink. */
export function createPageDrags(
	view: HTMLElement,
	clip: HTMLElement,
	style: PageTurnStyle,
	turn: (direction: 1 | -1, quiet: boolean) => boolean,
	report: () => void,
) {
	let drag: DragTurn | null = null;
	return {
		begin(direction: 1 | -1, side: 1 | -1): DragTurn | null {
			drag?.abort("land");
			drag = beginPageDrag({
				view,
				clip,
				style,
				way: side > 0 ? -1 : 1,
				isForward: direction > 0,
				turnQuietly: () => turn(direction, true),
				turnBackQuietly: () => void turn(-direction as 1 | -1, true),
				report,
				onEnd: () => {
					drag = null;
				},
			});
			return drag;
		},
		/** A turn from elsewhere: the drag lands first, so the turn starts from the page shown. */
		land: () => drag?.abort("land"),
		/** A relayout re-places the held page itself; one already let go lands first. */
		settle: () => drag?.abort("released"),
		drop: () => drag?.abort("drop"),
	};
}
