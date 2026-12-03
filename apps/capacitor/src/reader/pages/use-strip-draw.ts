import { useEffect, useReducer, useState } from "react";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { bitmapScale } from "./layout/fit";
import type { PageRenderer } from "./page-renderer";
import { createRenderScheduler, type RenderScheduler } from "./render-scheduler";
import { stripWindow } from "./strip-window";
import type { StripRange } from "./use-strip-range";

const STRIP_DRAW_DELAY_MS = 80;
/** Draws the pages `stripWindow` names at the strip's width times `zoom` and the screen's density. */
export function useStripScheduler(renderer: PageRenderer, at: StripRange, width: number, zoom = 1) {
	const [, changed] = useReducer((n: number) => n + 1, 0);
	const [scheduler, setScheduler] = useState<RenderScheduler | null>(null);
	useEffect(() => {
		const created = createRenderScheduler(renderer, changed, {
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
	const drawn = width * zoom;
	const key = JSON.stringify(stripWindow(at, renderer.pageCount, zoom > 1));
	useEffect(() => {
		if (!scheduler || drawn <= 0) return;
		const { visible, around, maxDraws } = JSON.parse(key) as ReturnType<typeof stripWindow>;
		scheduler.showPages(visible, around, (s) => bitmapScale(s, drawn / s.width, dpr), maxDraws);
	}, [scheduler, key, drawn, dpr]);
	return scheduler;
}
