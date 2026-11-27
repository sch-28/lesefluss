import { useEffect, useReducer, useState } from "react";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { bitmapScale } from "./layout/fit";
import type { PageRenderer } from "./page-renderer";
import { createRenderScheduler, type RenderScheduler } from "./render-scheduler";

/** Pages either side of the one in the middle of the screen kept drawn. */
const STRIP_KEEP_RADIUS = 3;
const STRIP_DRAW_DELAY_MS = 80;

/** Draws the pages around `middle` at the strip's width and the screen's density. */
export function useStripScheduler(renderer: PageRenderer, middle: number, width: number) {
	const [, changed] = useReducer((n: number) => n + 1, 0);
	const [scheduler, setScheduler] = useState<RenderScheduler | null>(null);
	useEffect(() => {
		const created = createRenderScheduler(renderer, changed, {
			keepRadius: STRIP_KEEP_RADIUS,
			delayMs: STRIP_DRAW_DELAY_MS,
			onFail: (reason) => reportPageViewFailed(reason),
		});
		setScheduler(created);
		return () => {
			created.close();
			setScheduler(null);
		};
	}, [renderer]);
	const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio;
	useEffect(() => {
		if (!scheduler || width <= 0) return;
		scheduler.show(middle, (size) => bitmapScale(size, width / size.width, dpr));
	}, [scheduler, middle, width, dpr]);
	return scheduler;
}
