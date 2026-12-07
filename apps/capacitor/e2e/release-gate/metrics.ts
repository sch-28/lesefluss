import { readFileSync } from "node:fs";
import { test } from "@playwright/test";

type Limits = { label: string; atLeast?: Record<string, number>; atMost?: Record<string, number> };

const { metrics } = JSON.parse(
	readFileSync(new URL("./thresholds.json", import.meta.url), "utf8"),
) as { metrics: Record<string, Limits> };

export type Metric =
	| "flingFps"
	| "flingFrameP95"
	| "longTasks"
	| "turnP95"
	| "openMs"
	| "fontChangeMs"
	| "memoryMb"
	| "memoryGrowthMb"
	| "pdfImportMs"
	| "pdfFirstPageMs"
	| "pdfRangeReadMs"
	| "pdfRangeLatencyRatio"
	| "pdfTurnLongTaskMs"
	| "pdfLiveCanvases"
	| "pdfHeapGrowthPct"
	| "pdfRendererLost"
	| "comicFirstPageMs"
	| "comicTurnLongTaskMs"
	| "comicLivePixels"
	| "comicLiveFrames"
	| "comicRendererLost";
export type Throttle = 1 | 4;

/**
 * Records a renderer metric for `pnpm gate:release`, which judges every
 * recorded value against thresholds.json and names each miss. Record before
 * any expect, so a failing assertion still leaves the measured values.
 */
export function measured(metric: Metric, throttle: Throttle, value: number) {
	test.info().annotations.push({
		type: "metric",
		description: JSON.stringify({ metric, throttle, value }),
	});
	return value;
}

function limit(bound: "atLeast" | "atMost", metric: Metric, throttle: Throttle) {
	const value = metrics[metric]?.[bound]?.[String(throttle)];
	if (value === undefined)
		throw new Error(`thresholds.json has no ${bound} ${metric} at ${throttle}x`);
	return value;
}

export const atLeast = (metric: Metric, throttle: Throttle) => limit("atLeast", metric, throttle);
export const atMost = (metric: Metric, throttle: Throttle) => limit("atMost", metric, throttle);
