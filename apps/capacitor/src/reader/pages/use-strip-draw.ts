import { useEffect, useReducer, useState } from "react";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { bitmapScale } from "./layout/fit";
import type { PageRenderer } from "./page-renderer";
import { createRenderScheduler, type RenderScheduler } from "./render-scheduler";
import { keepAround, type StripRange } from "./use-strip-range";

const STRIP_KEEP_RADIUS = 3;
const STRIP_DRAW_DELAY_MS = 80;
/** Draws the pages around the middle one at the strip's width times `zoom` and the screen's density. */
export function useStripScheduler(renderer: PageRenderer, at: StripRange, width: number, zoom = 1) {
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
	const radius = zoom > 1 ? keepAround(at) : STRIP_KEEP_RADIUS;
	const drawn = width * zoom;
	useEffect(() => {
		if (!scheduler || drawn <= 0) return;
		scheduler.show(at.middle, (size) => bitmapScale(size, drawn / size.width, dpr), radius);
	}, [scheduler, at.middle, drawn, dpr, radius]);
	return scheduler;
}
