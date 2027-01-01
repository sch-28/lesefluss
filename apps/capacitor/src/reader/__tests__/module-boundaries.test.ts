// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = resolve(import.meta.dirname, "../..");
const reader = join(src, "reader");
const isTest = (path: string) => /__tests__|__harness__|\.test\.tsx?$|\/src\/test\//.test(path);

function filesUnder(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return name === "node_modules" ? [] : filesUnder(path);
		return /\.tsx?$/.test(name) ? [path] : [];
	});
}

const specifiers = (source: string) =>
	[
		...source.matchAll(
			/(?:import|export)[^"']*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g,
		),
	].map((m) => m[1] ?? m[2]);

/** The source file a specifier names inside `src`, or null for a package. */
function resolveImport(from: string, spec: string): string | null {
	const base = spec.startsWith("@/")
		? join(src, spec.slice(2))
		: spec.startsWith(".")
			? resolve(dirname(from), spec)
			: null;
	if (!base) return null;
	for (const candidate of [
		base,
		`${base}.ts`,
		`${base}.tsx`,
		join(base, "index.ts"),
		join(base, "index.tsx"),
	]) {
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	}
	return null;
}

const imports = (file: string) => specifiers(readFileSync(file, "utf8"));

/** Where a module sits in the reader: its top-level folder, or the file at the root. */
const areaOf = (file: string) =>
	relative(reader, file)
		.split("/")[0]
		.replace(/\.tsx?$/, "");

/**
 * Who may import whom inside the reader. A feature talks to the reader only
 * through the ReaderApi, which the shell implements; nothing outside the reader
 * reaches in except the route's lazy import of the shell.
 */
const ALLOWED: Record<string, readonly string[]> = {
	model: [],
	dom: ["model"],
	"book-renderer": ["dom", "model"],
	"grace-registry": [],
	position: [],
	layouts: ["book-renderer", "dom", "model", "position"],
	decorations: ["layouts"],
	input: ["layouts"],
	overlays: ["layouts"],
	shell: [
		"book-renderer",
		"decorations",
		"dom",
		"grace-registry",
		"input",
		"layouts",
		"model",
		"overlays",
		"pages",
		"position",
	],
	pages: [],
};
const ENTRY = join(reader, "shell/reader-shell.tsx");

function violations(files: readonly string[], importsOf = imports): string[] {
	const found: string[] = [];
	for (const file of files) {
		const inside = file.startsWith(`${reader}/`);
		for (const spec of importsOf(file)) {
			const target = resolveImport(file, spec);
			if (!target?.startsWith(`${reader}/`)) continue;
			if (!inside) {
				if (target !== ENTRY) found.push(`${relative(src, file)} -> ${relative(src, target)}`);
				continue;
			}
			const from = areaOf(file);
			const to = areaOf(target);
			if (from !== to && !(ALLOWED[from] ?? []).includes(to))
				found.push(`${relative(src, file)} -> ${relative(src, target)}`);
		}
	}
	return found;
}

const readerFiles = filesUnder(reader).filter((f) => !isTest(f));

/** A module that outgrows its budget is doing a second job; split it, do not raise the number. */
const BUDGETS: Record<string, number> = {
	"book-renderer.ts": 110,
	"decorations/decorations.ts": 190,
	"grace-registry.ts": 60,
	"input/attach-input.ts": 265,
	"input/edge-scroll.ts": 60,
	"input/selection.ts": 80,
	"input/word-selection.ts": 160,
	"input/swipe-turns.ts": 130,
	"input/word-at-point.ts": 100,
	"dom/render-invariant.ts": 50,
	"dom/build-math.ts": 35,
	"dom/mark-sweep.ts": 50,
	"dom/render-section.ts": 650,
	"dom/layout-table.ts": 20,
	"dom/safe-values.ts": 40,
	"dom/typography.ts": 50,
	"dom/word-ranges.ts": 100,
	"layouts/book-end.ts": 25,
	"layouts/scroll-end.ts": 60,
	"layouts/idle.ts": 30,
	"layouts/image-relayout.ts": 35,
	"layouts/layout.ts": 140,
	"layouts/mouse-presses.ts": 100,
	"layouts/page-chunks.ts": 120,
	"layouts/page-direction.ts": 40,
	"layouts/page-geometry.ts": 120,
	"layouts/reader-geometry.ts": 100,
	"layouts/page-layout.ts": 325,
	"layouts/page-move.ts": 60,
	"layouts/page-drag.ts": 165,
	"layouts/page-screens.ts": 50,
	"layouts/page-wheel.ts": 25,
	"layouts/scroll-layout.ts": 383,
	"layouts/jump-target.ts": 40,
	"layouts/jump-context.ts": 33,
	"layouts/scroll-presses.ts": 100,
	"layouts/scroll-speed.ts": 40,
	"layouts/scroll-spacers.ts": 70,
	"layouts/scroll-words.ts": 40,
	"layouts/touch-presses.ts": 70,
	"model/book-model.ts": 220,
	"model/section-cuts.ts": 130,
	"model/legacy-links.ts": 60,
	"model/bare-urls.ts": 30,
	"model/legacy-markup.ts": 160,
	"overlays/block-end.ts": 50,
	"overlays/block-of.ts": 15,
	"overlays/discussion-markers.ts": 120,
	"overlays/overlays.ts": 124,
	"overlays/badge-edges.ts": 20,
	"overlays/reading-ruler.ts": 120,
	"pages/comic-pages.ts": 30,
	"pages/image-pages.ts": 105,
	"pages/turn-button.tsx": 31,
	"pages/use-spreads.ts": 95,
	"pages/layout/spread-plan.ts": 140,
	"pages/layout/shown-parts.ts": 30,
	"pages/comic-draw.ts": 60,
	"pages/comic-measure.ts": 35,
	"pages/image-page.ts": 85,
	"pages/decode-bitmap.ts": 75,
	"pages/decode-bitmap.worker.ts": 20,
	"pages/bitmap-canvas.ts": 65,
	"pages/drawn-page.ts": 35,
	"pages/fxl-frame.ts": 56,
	"pages/layout/fit.ts": 36,
	"pages/dark-paper.ts": 10,
	"pages/page-look.ts": 85,
	"pages/layout/plan.ts": 12,
	"pages/open-pages.ts": 12,
	"pages/page-errors.ts": 50,
	"pages/page-fail.ts": 40,
	"pages/page-failed.tsx": 36,
	"pages/page-frame.tsx": 95,
	"pages/page-strip.tsx": 189,
	"pages/page-label.ts": 13,
	"pages/page-placeholder.tsx": 20,
	"pages/pages-file.ts": 45,
	"pages/stream-pages.ts": 140,
	"pages/source-errors.ts": 30,
	"pages/page-renderer.ts": 60,
	"pages/page-source.ts": 25,
	"pages/page-view.tsx": 221,
	"pages/page-view-mark.ts": 5,
	"pages/page-zones.ts": 35,
	"pages/strip-geometry.ts": 35,
	"pages/strip-handle.ts": 65,
	"pages/strip-hold.ts": 60,
	"pages/strip-step.ts": 30,
	"pages/page-gestures.ts": 60,
	"pages/page-drag-layer.tsx": 77,
	"pages/use-page-drag.ts": 125,
	"pages/use-page-arrival.ts": 70,
	"pages/page-zoom.ts": 162,
	"pages/page-zoom-store.ts": 97,
	"pages/remembered-zoom.ts": 60,
	"pages/page-zoom-gestures.ts": 35,
	"pages/page-zoom-wheel.ts": 45,
	"pages/click-pairs.ts": 30,
	"pages/pdf-draw.ts": 65,
	"pages/here-mark.tsx": 60,
	"pages/pdf-lines.ts": 40,
	"pages/glyph-advances.ts": 65,
	"pages/char-widths.ts": 50,
	"pages/leader-dots.ts": 50,
	"pages/glyph-extent.ts": 20,
	"pages/pdf-page-leads.ts": 50,
	"pages/pdf-pages.ts": 105,
	"pages/pdf-links.ts": 90,
	"pages/page-content.ts": 12,
	"pages/page-links.tsx": 75,
	"pages/page-pins.tsx": 134,
	"pages/page-pin-marks.tsx": 60,
	"pages/page-loading.tsx": 15,
	"pages/tap-link.ts": 66,
	"pages/rotated-renderer.ts": 140,
	"pages/thumbnail-grid.tsx": 200,
	"pages/thumbnail-layout.ts": 65,
	"pages/use-attached-page.ts": 20,
	"pages/use-settled.ts": 12,
	"pages/use-box.ts": 30,
	"pages/use-zoom-frame.ts": 45,
	"pages/render-scheduler.ts": 195,
	"pages/use-late.ts": 20,
	"pages/use-page-draw.ts": 82,
	"pages/page-key-move.ts": 40,
	"pages/use-page-keys.ts": 45,
	"pages/use-strip-draw.ts": 35,
	"pages/use-strip-geometry.ts": 50,
	"pages/use-strip-range.ts": 45,
	"pages/strip-window.ts": 45,
	"pages/draw-lanes.ts": 60,
	"pages/limit.ts": 20,
	"pages/shared-reads.ts": 40,
	"pages/use-strip-zoom.ts": 110,
	"pages/use-strip-pinch.ts": 95,
	"pages/use-double-tap.ts": 40,
	"pages/use-strip-sizes.ts": 45,
	"pages/strip-measure.ts": 30,
	"pages/strip-estimate.ts": 20,
	"pages/strip-scroll-watch.ts": 30,
	"pages/use-strip-taps.ts": 40,
	"pages/page-detail.ts": 100,
	"pages/detail-tiles.ts": 80,
	"pages/tile-drawer.ts": 150,
	"pages/cropped-renderer.ts": 130,
	"pages/content-box.ts": 95,
	"pages/crop-box.tsx": 55,
	"pages/rotated-canvas.ts": 40,
	"pages/rotated-image.ts": 40,
	"pages/strip-scale.ts": 25,
	"pages/touch-fingers.ts": 25,
	"pages/use-laid-zoom.ts": 129,
	"pages/use-page-detail.ts": 30,
	"pages/use-strip-detail.ts": 90,
	"pages/use-view-detail.ts": 45,
	"pages/page-detail-layer.tsx": 35,
	"pages/use-page-pointers.ts": 280,
	"pages/use-page-wheel.ts": 40,
	"pages/use-page-fling.ts": 55,
	"pages/bar-presses.ts": 40,
	"pages/use-word-press.ts": 125,
	"pages/word-press-pointers.ts": 40,
	"pages/page-layers.tsx": 60,
	"pages/page-highlights.tsx": 155,
	"pages/page-search-hits.tsx": 70,
	"pages/word-boxes.ts": 45,
	"pages/word-top.ts": 48,
	"pages/page-highlight-bar.tsx": 60,
	"pages/page-presses.ts": 25,
	"pages/page-menu.tsx": 130,
	"pages/page-menu-items.tsx": 60,
	"pages/use-page-presses.ts": 90,
	"pages/use-inert-presses.ts": 75,
	"pages/drop-held-tap.ts": 30,
	"pages/word-press.ts": 40,
	"pages/page-selection.tsx": 85,
	"pages/pages-free.ts": 10,
	"pages/page-selection-bar.tsx": 155,
	"pages/marks/cropped-away.ts": 25,
	"pages/marks/db-marks.ts": 30,
	"pages/marks/draw-arbiter.ts": 155,
	"pages/marks/draw-surface.ts": 25,
	"pages/marks/mark-coords.ts": 45,
	"pages/marks/mark-history.ts": 86,
	"pages/marks/mark-hit.ts": 105,
	"pages/marks/mark-model.ts": 2,
	"pages/marks/mark-place.ts": 95,
	"pages/marks/mark-shapes.ts": 120,
	"pages/marks/mark-tools.ts": 265,
	"pages/marks/mark-notices.ts": 114,
	"pages/marks/mark-words.ts": 20,
	"pages/marks/mark-writes.ts": 60,
	"pages/marks/marks-io.ts": 35,
	"pages/marks/marks-on-pages.ts": 45,
	"pages/marks/marks-store.ts": 395,
	"pages/marks/stored-marks.ts": 80,
	"pages/marks/note-box-style.ts": 60,
	"pages/marks/page-drawing.ts": 48,
	"pages/marks/page-marks-layer.tsx": 120,
	"pages/marks/page-notes.tsx": 225,
	"pages/marks/simplify.ts": 75,
	"pages/marks/use-draw-input.ts": 165,
	"pages/marks/strip-draw-pointers.ts": 70,
	"pages/marks/use-drawing-state.ts": 105,
	"pages/marks/use-draw-style.ts": 45,
	"pages/page-text-layer.tsx": 192,
	"pages/book-text.ts": 35,
	"pages/page-text.ts": 100,
	"pages/page-words.ts": 165,
	"pages/word-align.ts": 90,
	"pages/use-mouse-drag-scroll.ts": 60,
	"position/controller.ts": 503,
	"position/channel.ts": 15,
	"position/content-check.ts": 25,
	"position/foreign-move.ts": 20,
	"position/gesture-tail.ts": 80,
	"position/jump-history.ts": 68,
	"position/auto-scroll.ts": 35,
	"position/input-frames.ts": 15,
	"position/intent.ts": 160,
	"position/owners.ts": 77,
	"position/save-writer.ts": 245,
	"position/seek-baseline.ts": 15,
	"position/settle-tail.ts": 46,
	"position/types.ts": 132,
	"shell/asked-page.ts": 35,
	"shell/bar-cues.ts": 35,
	"shell/book-anchors.tsx": 75,
	"shell/browse-strip.tsx": 49,
	"shell/browsing-title.tsx": 12,
	"shell/browse-buttons.tsx": 55,
	"shell/jump-steps.tsx": 45,
	"shell/use-auto-scroll.ts": 95,
	"shell/auto-scroll-controls.tsx": 75,
	"shell/docked-controls.tsx": 20,
	"shell/ambience-action.ts": 35,
	"shell/action-list.ts": 125,
	"shell/action-button.tsx": 50,
	"shell/use-header-fold.ts": 30,
	"shell/use-reader-actions.ts": 50,
	"shell/ambience-context.ts": 15,
	"shell/ambience-cue.tsx": 45,
	"shell/reader-ambience.tsx": 70,
	"shell/browse-strip-inset.ts": 10,
	"shell/book-outline.ts": 70,
	"shell/book-taps.tsx": 100,
	"shell/bottom-band.tsx": 30,
	"shell/glossary-entry-sheet.tsx": 70,
	"shell/goal-follow.ts": 45,
	"shell/image-zoom.tsx": 50,
	"shell/zoom-viewing.tsx": 40,
	"shell/chapter-gate.tsx": 50,
	"shell/load-status.tsx": 65,
	"shell/chrome-column.ts": 30,
	"shell/chrome-frame.tsx": 70,
	"shell/pane-resize-handle.tsx": 80,
	"shell/reader-pane.tsx": 120,
	"shell/reader-pane-prefs.ts": 115,
	"shell/use-pane-controls.ts": 48,
	"shell/chrome-strip.tsx": 15,
	"shell/book-end.tsx": 136,
	"shell/book-end-edits.ts": 80,
	"shell/book-end-note.tsx": 90,
	"shell/book-end-rating.tsx": 20,
	"shell/book-finish.ts": 115,
	"shell/finish-on-end.ts": 55,
	"shell/collection-next.tsx": 140,
	"shell/end-cover.tsx": 31,
	"shell/book-end-stats.tsx": 60,
	"shell/collection-next-offer.tsx": 100,
	"shell/external-follow.ts": 114,
	"shell/external-follow-types.ts": 25,
	"shell/focus-back.ts": 18,
	"shell/fullscreen-frame.tsx": 96,
	"shell/key-commands.ts": 46,
	"shell/use-window-page-color.ts": 30,
	"shell/follow-toast.ts": 26,
	"shell/go-there.ts": 25,
	"shell/held-counts.ts": 15,
	"shell/device-deferral.ts": 48,
	"shell/discussion-places.tsx": 95,
	"shell/gesture-deferral.ts": 30,
	"shell/reader-opening.tsx": 95,
	"shell/reader-shell.tsx": 240,
	"shell/layout-views/page-positions.ts": 90,
	"shell/layout-views/past-end.ts": 50,
	"shell/layout-views/local-page.ts": 45,
	"shell/layout-views/pages.ts": 83,
	"shell/layout-views/pages-api.ts": 25,
	"shell/layout-views/quiet-moves.ts": 30,
	"shell/layout-views/text.ts": 82,
	"shell/layout-views/text-layout.ts": 25,
	"shell/layout-views/strip.ts": 210,
	"shell/layout-views/strip-spot.ts": 30,
	"shell/layout-views/strip-resume.ts": 45,
	"shell/layout-views/strip-scrolls.ts": 80,
	"shell/layout-views/strip-zoom-input.ts": 45,
	"shell/layout-views/strip-word-aim.ts": 30,
	"shell/layout-views/strip-places.ts": 30,
	"shell/layout-views/layout-view.ts": 20,
	"shell/layout-views/linked-pdf-outline.ts": 25,
	"shell/layout-views/viewport-moves.ts": 25,
	"shell/listener-set.ts": 20,
	"shell/markers-at-my-word.tsx": 25,
	"shell/on-suspend.ts": 30,
	"shell/outline.ts": 45,
	"shell/opening-spinner.tsx": 30,
	"shell/page-book-shell.tsx": 125,
	"shell/page-chrome.tsx": 203,
	"shell/page-search.tsx": 180,
	"shell/page-columns.ts": 25,
	"shell/draw-turns.tsx": 65,
	"shell/page-bars.tsx": 52,
	"shell/page-drawing-controls.tsx": 135,
	"shell/draw-tools.tsx": 125,
	"shell/use-is-list-too-tall.ts": 35,
	"shell/draw-style-button.tsx": 108,
	"shell/colour-dot.tsx": 20,
	"shell/draw-header-actions.tsx": 65,
	"shell/undo-redo.tsx": 45,
	"shell/told-steps.ts": 30,
	"shell/page-drawings-list.tsx": 125,
	"shell/drawing-spot.ts": 20,
	"shell/drawings-toolbar.tsx": 55,
	"shell/draw-hint.tsx": 50,
	"shell/cropped-drawings-hint.tsx": 100,
	"shell/page-hints.tsx": 20,
	"shell/use-page-drawing.ts": 45,
	"shell/use-drawing-keys.ts": 35,
	"shell/page-discussion.tsx": 205,
	"shell/page-bar.tsx": 130,
	"shell/page-bookmark-rows.ts": 25,
	"shell/page-bookmark-command.ts": 20,
	"shell/page-key-commands.ts": 55,
	"shell/page-action-commands.ts": 65,
	"shell/use-page-commands.ts": 65,
	"shell/pausable-view.tsx": 60,
	"shell/session-pause-command.ts": 20,
	"shell/pdf-page-bookmarks.ts": 40,
	"shell/page-contents.tsx": 63,
	"shell/page-highlights-tab.ts": 45,
	"shell/page-option-rows.tsx": 62,
	"shell/spread-option-rows.tsx": 60,
	"shell/use-page-options.ts": 45,
	"shell/file-pages.tsx": 80,
	"shell/page-go-to.tsx": 80,
	"shell/page-reader-back.ts": 15,
	"shell/page-slider.ts": 60,
	"shell/use-file-hints.ts": 35,
	"shell/use-webtoon-offer.ts": 54,
	"shell/page-zoom-controls.tsx": 43,
	"shell/fit-row.tsx": 26,
	"shell/page-look-rows.tsx": 135,
	"shell/use-page-look.ts": 55,
	"shell/replaced-pages.ts": 55,
	"shell/text-drawings.tsx": 42,
	"shell/use-book-file.ts": 62,
	"shell/use-storage-place.ts": 65,
	"shell/use-book-pages.ts": 65,
	"shell/use-book-repair.ts": 45,
	"shell/use-page-sitting.ts": 46,
	"shell/page-linking-status.tsx": 25,
	"shell/pages-status.tsx": 66,
	"shell/pdf-page-shell.tsx": 148,
	"shell/file-view.tsx": 82,
	"shell/use-page-links.tsx": 30,
	"shell/link-confirm.tsx": 70,
	"shell/page-thumbnails.tsx": 75,
	"shell/rotation-row.tsx": 35,
	"shell/use-linked-pdf-outline.ts": 28,
	"shell/use-page-spreads.ts": 45,
	"shell/use-page-text.ts": 70,
	"shell/use-book-zoom.ts": 15,
	"shell/use-here-word.ts": 20,
	"shell/use-jump-start.ts": 30,
	"shell/use-page-turn-keys.ts": 28,
	"shell/use-page-turns.ts": 35,
	"shell/use-shown-pages.ts": 34,
	"shell/crop-row.tsx": 25,
	"shell/playback-bridges.ts": 100,
	"shell/rsvp-bridge.ts": 58,
	"shell/playback-controls.tsx": 50,
	"shell/position-signals.ts": 30,
	"shell/progress-keys.ts": 35,
	"shell/progress-label.tsx": 100,
	"shell/progress-slider.tsx": 50,
	"shell/quick-rsvp.tsx": 185,
	"shell/read-aloud-command.ts": 40,
	"shell/reader-api.ts": 40,
	"shell/reader-back.ts": 40,
	"shell/reader-chrome.tsx": 245,
	"shell/reader-discussion.tsx": 100,
	"shell/reader-discussion-sheets.tsx": 75,
	"shell/reader-diagnostics.ts": 70,
	"shell/reader-header.tsx": 85,
	"shell/reader-header-actions.tsx": 109,
	"shell/reader-menu.tsx": 116,
	"shell/reader-nav.tsx": 22,
	"shell/reader-session.ts": 190,
	"shell/reader-sheets.tsx": 152,
	"shell/rendered-book.tsx": 202,
	"shell/rsvp-mode.tsx": 95,
	"shell/listen-hint.tsx": 15,
	"shell/tab-focus.ts": 35,
	"shell/text-book-shell.tsx": 70,
	"shell/rsvp-settings.ts": 30,
	"shell/scrub-bar.tsx": 128,
	"shell/scrub-track.tsx": 115,
	"shell/search-hit-bar.tsx": 40,
	"shell/search-hits.ts": 60,
	"shell/hit-steps.ts": 45,
	"shell/hit-jump.ts": 60,
	"shell/leave-spots.ts": 45,
	"shell/selection-bar.tsx": 160,
	"shell/selection-marks.tsx": 130,
	"shell/use-selected-highlight.ts": 20,
	"shell/session-feed.ts": 60,
	"shell/session-stamps.ts": 45,
	"shell/status-line/status-line.tsx": 115,
	"shell/status-line/status-slot.tsx": 130,
	"shell/status-line/status-values.ts": 85,
	"shell/use-annotation-taps.ts": 50,
	"shell/use-bar-shown.ts": 20,
	"shell/use-browse-chrome.tsx": 91,
	"shell/use-chapter-nav.tsx": 95,
	"shell/use-held-session.ts": 45,
	"shell/use-decoration-data.ts": 60,
	"shell/use-layout-view.ts": 115,
	"shell/use-overlay-data.ts": 70,
	"shell/use-page-linking.tsx": 75,
	"shell/use-paired-device.ts": 30,
	"shell/use-playing-elsewhere.ts": 15,
	"shell/use-playback.ts": 60,
	"shell/use-rsvp.ts": 84,
	"shell/use-rsvp-audio.ts": 45,
	"shell/use-reader-commands.ts": 115,
	"shell/use-reader-session.ts": 70,
	"shell/use-reading-ruler.ts": 40,
	"shell/use-rsvp-start.ts": 45,
	"shell/use-search-hits.ts": 50,
	"shell/use-session-feed.ts": 50,
	"shell/use-session-pause.tsx": 35,
	"shell/use-browsing.ts": 15,
	"shell/page-span.ts": 15,
	"shell/use-page-bookmarks.ts": 60,
	"shell/use-sheets.ts": 42,
	"shell/use-page-sheets.ts": 20,
	"shell/use-tracked-view.ts": 75,
	"shell/use-voice-on-screen.ts": 42,
	"shell/use-typography.ts": 70,
	"shell/use-voice.ts": 110,
	"shell/use-voice-controls.ts": 30,
	"shell/use-volume-keys.ts": 60,
	"shell/use-word-tap.tsx": 85,
	"shell/time-left-label.tsx": 35,
	"shell/view-moves.ts": 60,
	"shell/view-kind.ts": 50,
	"shell/unlinked-note.tsx": 25,
	"shell/view-row.tsx": 80,
	"shell/read-as-row.tsx": 60,
	"shell/viewer-close.tsx": 20,
	"shell/viewer-original.tsx": 25,
	"shell/word-actions.tsx": 130,
};

describe("reader module boundaries", () => {
	it("no module reaches past the reader interface", () => {
		expect(
			violations([
				...readerFiles,
				...filesUnder(src).filter((f) => !f.startsWith(`${reader}/`) && !isTest(f)),
			]),
		).toEqual([]);
	});

	it("flags a module that imports a layout, the DOM or the controller past its area", () => {
		const feature = join(src, "pages/reader/feature.ts");
		const check = (file: string, spec: string) => violations([file], () => [spec]);
		expect(check(feature, "../../reader/layouts/scroll-layout")).toHaveLength(1);
		expect(check(feature, "@/reader/dom/render-section")).toHaveLength(1);
		expect(check(feature, "@/reader/position/controller")).toHaveLength(1);
		expect(check(feature, "@/reader/shell/reader-shell")).toEqual([]);
		expect(check(join(reader, "position/controller.ts"), "../layouts/layout")).toHaveLength(1);
		expect(check(join(reader, "dom/render-section.ts"), "../shell/reader-api")).toHaveLength(1);
	});

	it("no reader module, nor anything it imports, uses list virtualization", () => {
		// The contents sheet lists a series' chapters, not the book's text.
		const seen = new Set([join(src, "pages/library/series-chapter-list.tsx")]);
		const packages = new Set<string>();
		const walk = (file: string) => {
			if (seen.has(file)) return;
			seen.add(file);
			for (const spec of imports(file)) {
				const target = resolveImport(file, spec);
				if (target) walk(target);
				else if (!spec.startsWith(".") && !spec.startsWith("@/")) packages.add(spec);
			}
		};
		for (const file of readerFiles) walk(file);
		expect(
			[...packages].filter((p) =>
				/^(virtua|react-window|react-virtuoso|@tanstack\/react-virtual)/.test(p),
			),
		).toEqual([]);
		expect(readFileSync(join(reader, "dom/reader.css"), "utf8")).not.toMatch(/content-visibility/);
	});

	it("no reader module reads document.fonts.ready, which crashes WebKit before Safari 17 (LESE-92.18)", () => {
		expect(readerFiles.filter((f) => /fonts\.ready/.test(readFileSync(f, "utf8")))).toEqual([]);
	});
});

const CLASSIC_READER = [
	"pages/reader/index.tsx",
	"pages/reader/scroll-view.tsx",
	"pages/reader/page-view/index.tsx",
	"pages/reader/paragraph.tsx",
	"pages/reader/browse-bar.tsx",
	"pages/reader/word-gestures.ts",
	"pages/reader/use-browse-mode.ts",
	"pages/reader/use-anchor-hold.ts",
	"pages/reader/use-reader-back.ts",
	"pages/mini/use-mini-takeover.ts",
];

describe("one reader", () => {
	it("the classic reader's modules stay deleted (LESE-302.7)", () => {
		expect(CLASSIC_READER.filter((file) => existsSync(join(src, file)))).toEqual([]);
	});

	it("every module under pages/reader is reachable from the app", () => {
		const seen = new Set<string>();
		const walk = (file: string) => {
			if (seen.has(file)) return;
			seen.add(file);
			for (const spec of imports(file)) {
				const target = resolveImport(file, spec);
				if (target) walk(target);
			}
		};
		walk(join(src, "main.tsx"));
		const unreached = filesUnder(join(src, "pages/reader")).filter(
			(f) => !isTest(f) && !seen.has(f),
		);
		expect(unreached.map((f) => relative(src, f))).toEqual([]);
	});
});

describe("reader line budgets", () => {
	it("every reader module has a budget", () => {
		expect(readerFiles.map((f) => relative(reader, f)).sort()).toEqual(Object.keys(BUDGETS).sort());
	});

	it.each(Object.entries(BUDGETS))("%s stays within %i lines", (file, budget) => {
		expect(readFileSync(join(reader, file), "utf8").split("\n").length).toBeLessThanOrEqual(budget);
	});
});
