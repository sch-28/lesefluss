/**
 * Full-area overlay shown while the reading session is manually paused
 * (two-finger tap or P); a tap, a two-finger tap or P resumes. It covers the
 * active view and the progress bar, which in the reader lies over the text
 * after it in the DOM, hence the z-index; the header above the container
 * stays usable.
 *
 * Activation is ignored for a grace period after mount: the browser may
 * synthesize a trailing click from the very touch sequence that opened the
 * overlay, which would otherwise resume immediately.
 */
import { Pause } from "lucide-react";
import { useEffect, useRef } from "react";
import { isMobileNavigator } from "@/utils/mobile-browser";
import { IS_WEB } from "@/utils/platform";
import { createTwoFingerTapDetector } from "./two-finger-tap";

const RESUME_GRACE_MS = 350;
const HAS_KEYS = IS_WEB && !isMobileNavigator();

type Props = {
	onResume: () => void;
};

export function SessionPauseOverlay({ onResume }: Props) {
	const mountedAtRef = useRef(Date.now());
	const ref = useRef<HTMLDivElement>(null);
	const resume = useRef(onResume);
	resume.current = onResume;
	// The overlay covers the view whose listener paused, so it hears the two-finger tap that resumes.
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const detector = createTwoFingerTapDetector(() => resume.current());
		const start = (event: TouchEvent) => detector.touchstart(event);
		const move = (event: TouchEvent) => detector.touchmove(event);
		const end = (event: TouchEvent) => detector.touchend(event);
		const cancel = () => detector.touchcancel();
		el.addEventListener("touchstart", start, { passive: true });
		el.addEventListener("touchmove", move, { passive: true });
		el.addEventListener("touchend", end, { passive: true });
		el.addEventListener("touchcancel", cancel);
		return () => {
			el.removeEventListener("touchstart", start);
			el.removeEventListener("touchmove", move);
			el.removeEventListener("touchend", end);
			el.removeEventListener("touchcancel", cancel);
		};
	}, []);

	return (
		<div
			ref={ref}
			className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background/80 p-6 text-center backdrop-blur-sm"
			data-testid="session-pause-overlay"
			onPointerDownCapture={(e) => e.stopPropagation()}
			onClickCapture={(e) => {
				e.stopPropagation();
				if (Date.now() - mountedAtRef.current < RESUME_GRACE_MS) return;
				onResume();
			}}
		>
			<Pause className="size-10 opacity-60" aria-hidden />
			<p className="text-base">Reading paused</p>
			<p className="text-sm opacity-60">
				{HAS_KEYS ? "Click or press P to resume" : "Tap to resume"}
			</p>
		</div>
	);
}
