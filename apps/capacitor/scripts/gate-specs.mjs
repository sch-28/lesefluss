/** The renderer performance specs: timed, so they run alone, once, in the release gate. */
export const RENDERER_SPECS = [
	"e2e/renderer-open.spec.ts",
	"e2e/renderer-scroll-fling.spec.ts",
	"e2e/renderer-decorations.spec.ts",
	"e2e/renderer-page-turn.spec.ts",
	"e2e/renderer-scroll-font.spec.ts",
];

/**
 * The specs outside e2e/position that issue frames through BeginFrameControl.
 * Chromium wedges such a frame under CPU contention (LESE-243), so they run
 * one at a time in the release gate and in `pnpm e2e:lowfps`, not in the
 * parallel e2e.
 */
export const FRAMED_SPECS = [
	"e2e/position-fling.spec.ts",
	"e2e/position-late-resize.spec.ts",
	"e2e/position-reopen.spec.ts",
	"e2e/renderer-scroll-above.spec.ts",
	"e2e/renderer-scroll-short.spec.ts",
	"e2e/renderer-scroll-trim.spec.ts",
];
