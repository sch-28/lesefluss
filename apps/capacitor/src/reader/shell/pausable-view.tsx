import { type ReactNode, useEffect, useRef } from "react";
import { useRegisterCommands } from "@/commands/registry";
import { createTwoFingerTapDetector } from "@/pages/reader/two-finger-tap";
import { PagesFreeContext } from "../pages/pages-free";
import { type SessionPause, sessionPauseCommand } from "./session-pause-command";

export type ShownPause = SessionPause & { overlay: ReactNode };

/**
 * A page view the reader pauses with a two-finger tap or P, while it `isFree`. The touches are read in the capture
 * phase, so the view's own pinch and pan handling cannot hide them.
 */
export function PausableView({
	pause,
	isFree,
	children,
}: {
	pause: ShownPause;
	/** No sheet or popover holds the keys, and no drawing the fingers. */
	isFree: boolean;
	children: ReactNode;
}) {
	useRegisterCommands([sessionPauseCommand(pause, () => isFree)]);
	const ref = useRef<HTMLDivElement>(null);
	const toggle = useRef(pause.toggle);
	toggle.current = () => isFree && pause.toggle();
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const detector = createTwoFingerTapDetector(() => toggle.current());
		const listeners = {
			touchstart: (event: TouchEvent) => detector.touchstart(event),
			touchmove: (event: TouchEvent) => detector.touchmove(event),
			touchend: (event: TouchEvent) => detector.touchend(event),
			touchcancel: () => detector.touchcancel(),
		};
		const options = { capture: true, passive: true };
		for (const [type, listener] of Object.entries(listeners))
			el.addEventListener(type, listener as EventListener, options);
		return () => {
			for (const [type, listener] of Object.entries(listeners))
				el.removeEventListener(type, listener as EventListener, options);
		};
	}, []);
	return (
		<>
			<div ref={ref} className="contents">
				<PagesFreeContext.Provider value={isFree}>{children}</PagesFreeContext.Provider>
			</div>
			{pause.overlay}
		</>
	);
}
