import { Button } from "@lesefluss/ui/button";
import { useEffect, useState } from "react";
import { FINE_POINTER_QUERY, useMediaQuery } from "@/hooks/use-media-query";

// Per install, not synced: each device teaches its own fingers once.
const SEEN_KEY = "lesefluss:draw-hint-seen";
const MOUSE = "Drag to draw, hold Space and drag to move";
const TOUCH = "One finger draws, two fingers move and zoom";
const PEN = "With a pen, the pen draws and a finger moves the page.";

function isSeen(): boolean {
	try {
		return localStorage.getItem(SEEN_KEY) === "1";
	} catch {
		return false;
	}
}

function markSeen(): void {
	try {
		localStorage.setItem(SEEN_KEY, "1");
	} catch {}
}

/** Drawing mode's first-use hint: shown on the first start only, until Got it or Done. */
export function DrawHint() {
	const [isShown, setShown] = useState(() => !isSeen());
	const hasMouse = useMediaQuery(FINE_POINTER_QUERY);
	useEffect(() => {
		if (isShown) markSeen();
	}, [isShown]);
	if (!isShown) return null;
	return (
		<div
			role="status"
			className="absolute top-3 left-1/2 z-10 flex w-[min(26rem,calc(100%-1.5rem))] -translate-x-1/2 items-center gap-3 rounded-2xl border border-border bg-background py-2 pr-2 pl-4 shadow-md"
			data-testid="draw-hint"
		>
			<div className="min-w-0 flex-1">
				<p className="m-0 font-medium text-foreground text-sm">{hasMouse ? MOUSE : TOUCH}</p>
				{!hasMouse && <p className="m-0 text-muted-foreground text-xs">{PEN}</p>}
			</div>
			<Button variant="ghost" size="sm" onClick={() => setShown(false)}>
				Got it
			</Button>
		</div>
	);
}
