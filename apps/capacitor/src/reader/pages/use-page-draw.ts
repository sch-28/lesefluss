import { useEffect, useReducer, useState } from "react";
import type { PageFit } from "@/services/page-fit";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { bitmapScale, fitPage } from "./layout/fit";
import type { PageRenderer, PageSize } from "./page-renderer";
import { createRenderScheduler, type PageState, type RenderScheduler } from "./render-scheduler";

const PENDING: PageState = { status: "pending" };

/**
 * Draws `current` and its neighbours to fit `box`, sharp at `zoom`. `fitted` (the page at 100 %)
 * stays null until the current page is measured, so its frame first appears at its final size.
 */
export function usePageDraw(
	renderer: PageRenderer,
	current: number,
	box: PageSize | null,
	{ fit, zoom }: { fit: PageFit; zoom: number },
) {
	const [, changed] = useReducer((n: number) => n + 1, 0);
	const [scheduler, setScheduler] = useState<RenderScheduler | null>(null);
	useEffect(() => {
		const created = createRenderScheduler(renderer, changed, {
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
		if (!scheduler || !box || box.width <= 0 || box.height <= 0) return;
		scheduler.show(current, (size) => bitmapScale(size, fitPage(size, box, fit).scale * zoom, dpr));
	}, [scheduler, current, box, dpr, fit, zoom]);

	const state = scheduler?.state(current) ?? PENDING;
	const size = renderer.size(current);
	// A failed page still needs a frame to say so: its size may be unknown, or so tiny it fits at Infinity.
	const atFit = box && size ? fitPage(size, box, fit) : null;
	const fitted = !box
		? null
		: atFit && Number.isFinite(atFit.scale)
			? atFit
			: state.status === "failed"
				? box
				: null;
	return { fitted, state, retry: () => scheduler?.retry(current) };
}
