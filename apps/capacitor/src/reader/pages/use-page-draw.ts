import { useEffect, useReducer, useState } from "react";
import type { PageFit } from "@/services/page-fit";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { bitmapScale, fitPage } from "./layout/fit";
import { shownParts } from "./layout/shown-parts";
import { spreadSize } from "./layout/spread-plan";
import type { PageRenderer, PageSize } from "./page-renderer";
import { createRenderScheduler, type PageState, type RenderScheduler } from "./render-scheduler";

const PENDING: PageState = { status: "pending" };

/**
 * Draws the `shown` pages (one, or a spread left to right on screen) to fit `box`
 * together, sharp at `zoom`, and keeps the pages `around` them drawn. `fitted`
 * (the frame at 100 %) stays null until every shown page is measured, so the
 * frame first appears at its final size.
 */
export function usePageDraw(
	renderer: PageRenderer,
	shown: readonly number[],
	around: readonly number[],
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

	const sizes = shown.map((index) => renderer.size(index));
	const known = sizes.every((size) => size !== null) ? (sizes as PageSize[]) : null;
	const spread = known && spreadSize(known);
	const atFit = box && spread ? fitPage(spread.size, box, fit, shown.length) : null;
	const isFitted = atFit !== null && Number.isFinite(atFit.scale);

	const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio;
	const shownKey = shown.join(",");
	const aroundKey = around.join(",");
	const atFitScale = isFitted ? atFit.scale : null;
	const spreadHeight = spread?.size.height ?? null;
	useEffect(() => {
		if (!scheduler || !box || box.width <= 0 || box.height <= 0) return;
		const pages = shownKey.split(",").map(Number);
		const neighbours = aroundKey ? aroundKey.split(",").map(Number) : [];
		const neighbourBox = pages.length > 1 ? { width: box.width / 2, height: box.height } : box;
		scheduler.showPages(pages, neighbours, (size, index) => {
			// A shown page takes its share of the spread's scale; a neighbour fits its share of the box.
			const cssScale =
				pages.includes(index) && atFitScale !== null && spreadHeight !== null
					? (atFitScale * spreadHeight) / size.height
					: fitPage(size, neighbourBox, fit).scale;
			return bitmapScale(size, cssScale * zoom, dpr);
		});
	}, [scheduler, shownKey, aroundKey, box, dpr, fit, zoom, atFitScale, spreadHeight]);

	const states = shown.map((index) => scheduler?.state(index) ?? PENDING);
	const anyFailed = states.some((state) => state.status === "failed");
	// A failed page still needs a frame to say so: its size may be unknown, or so tiny it fits at Infinity.
	const fitted = !box ? null : isFitted ? atFit : anyFailed ? box : null;
	const parts = shownParts(
		shown,
		fitted,
		isFitted && spread ? { spread, scale: atFit.scale } : null,
	);
	return {
		fitted,
		parts,
		stateOf: (index: number) => states[shown.indexOf(index)] ?? PENDING,
		retry: (index: number) => scheduler?.retry(index),
		stateAt: (index: number) => scheduler?.state(index) ?? PENDING,
	};
}
