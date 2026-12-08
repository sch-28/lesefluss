import type * as React from "react";
import { useLayoutEffect, useRef } from "react";

import { isMotionReduced } from "../lib/use-prefers-reduced-motion";

const HEIGHT_TRANSITION: KeyframeAnimationOptions = {
	duration: 200,
	easing: "cubic-bezier(0.22, 1, 0.36, 1)",
};

/** A content change this soon after the last one continues a run of changes. */
const STREAK_GAP_MS = 50;
/** From this many changes in a row the box follows at once: a user is dragging a size. */
const STREAK_TO_FOLLOW = 3;

/**
 * Glides to its content's new height instead of jumping, so a dialog's next step or an
 * error line moves the buttons below it smoothly (LESE-404). The content is laid out at
 * once; only the box around it animates, clipped while it does.
 */
function AnimatedHeight({ className, children, ...props }: React.ComponentProps<"div">) {
	const outer = useRef<HTMLDivElement>(null);
	const inner = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const box = outer.current;
		const content = inner.current;
		if (!box || !content || typeof ResizeObserver === "undefined") return;
		let shown = content.offsetHeight;
		let lastChangeAt = Number.NEGATIVE_INFINITY;
		let streak = 0;
		let running: Animation | null = null;
		const observer = new ResizeObserver(() => {
			const next = content.offsetHeight;
			if (next === shown) return;
			// Mid-glide the box stands between two heights: the next glide starts there.
			const from = running ? box.offsetHeight : shown;
			shown = next;
			running?.cancel();
			running = null;
			// Changes frame after frame are the user resizing something (a textarea's grip):
			// the box follows at once, a glide would trail behind and clip it. Two quick
			// steps (busy, then the next step from a fast server) still glide.
			const now = performance.now();
			streak = now - lastChangeAt < STREAK_GAP_MS ? streak + 1 : 1;
			lastChangeAt = now;
			if (streak >= STREAK_TO_FOLLOW || isMotionReduced() || typeof box.animate !== "function") {
				box.style.overflow = "";
				return;
			}
			// clip with a margin, not hidden: a focus ring at the box's edge stays whole.
			box.style.overflow = "clip";
			box.style.overflowClipMargin = "4px";
			const animation = box.animate(
				[{ height: `${from}px` }, { height: `${next}px` }],
				HEIGHT_TRANSITION,
			);
			running = animation;
			const settle = () => {
				if (running !== animation) return;
				running = null;
				box.style.overflow = "";
			};
			animation.onfinish = settle;
			animation.oncancel = settle;
		});
		observer.observe(content);
		return () => {
			observer.disconnect();
			running?.cancel();
		};
	}, []);

	return (
		<div ref={outer} data-slot="animated-height" className="shrink-0">
			<div ref={inner} className={className} {...props}>
				{children}
			</div>
		</div>
	);
}

export { AnimatedHeight };
