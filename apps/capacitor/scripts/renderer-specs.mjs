/** The renderer performance specs: timed, so they run alone, once, in the release gate. */
export const RENDERER_SPECS = [
	"e2e/renderer-open.spec.ts",
	"e2e/renderer-scroll-fling.spec.ts",
	"e2e/renderer-decorations.spec.ts",
	"e2e/renderer-page-turn.spec.ts",
	"e2e/renderer-scroll-font.spec.ts",
];
