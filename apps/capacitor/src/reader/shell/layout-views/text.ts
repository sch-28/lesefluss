import { createDecorations } from "../../decorations/decorations";
import { attachInput } from "../../input/attach-input";
import { positionViewOf } from "../../layouts/layout";
import { scrollEnd } from "../../layouts/scroll-end";
import { createOverlays } from "../../overlays/overlays";
import { barCues, barTap } from "../bar-cues";
import { createReaderApi } from "../reader-api";
import { watchReaderView } from "../reader-diagnostics";
import type { ReaderSession } from "../reader-session";
import { markTabFocus } from "../tab-focus";
import type { LayoutOptions, LayoutView } from "../use-layout-view";
import { withSpokenRuler } from "../use-reading-ruler";
import { viewMoves } from "../view-moves";
import { quietMoves } from "./quiet-moves";
import { textLayout } from "./text-layout";
import { viewportMoves } from "./viewport-moves";

/** The text kind's view: the session's book laid out in `host`, and its teardown. */
export function buildTextView(
	host: HTMLElement,
	session: ReaderSession,
	on: LayoutOptions,
): { view: LayoutView; destroy: () => void } {
	const { renderer, controller } = session;
	const { paginationStyle } = on;
	const { page, scroll, layout } = textLayout(session, on);
	layout.render(host);
	const end = scrollEnd(scroll, host, renderer.model.sections.length);
	// Keys page the book only while its view has the focus.
	const viewport = host.querySelector<HTMLElement>("[tabindex]");
	viewport?.focus({ preventScroll: true });
	const stopTabFocus = viewport ? markTabFocus(viewport) : () => {};
	const cues = barCues();
	const moves = viewMoves(controller, () => cues.cue("hide"));
	const stopNavigate = layout.onUserNavigate(moves.sink);
	const quiet = quietMoves(moves);
	const { edgeScroll, ...steps } = viewportMoves(page, viewport, moves.sink);
	const base = positionViewOf(layout);
	const detach = controller.attach(quiet.ofView(end ? end.view(base) : base));
	const stopWatching = watchReaderView(host, layout, session, paginationStyle);
	const readerApi = createReaderApi(layout, controller, paginationStyle);
	const overlays = createOverlays(renderer.root, layout);
	const { badgeAt, discussion } = overlays;
	const decorations = withSpokenRuler(createDecorations(), overlays.ruler);
	const stopDecorating = layout.onSectionsChange(decorations.sync);
	const input = attachInput(host, layout, {
		wordTap: page ? undefined : on.onWordTap,
		annotationTap: (word, x, y) =>
			on.onAnnotationTap({ word, badge: badgeAt(x, y), discussion: discussion.markerAt(x, y) }),
		twoFingerTap: on.onTwoFingerTap,
		selection: on.onSelection,
		highlightAt: on.highlightAt,
		edgeTurn: page ? quiet.edgeTurn(page) : undefined,
		edgeScroll,
		swipe: page ? (side) => void page.turnTowards(side) : undefined,
		dragTurn: page?.beginDrag,
		tap: barTap(cues, viewport, !!page),
	});
	const api = { ...readerApi, relayout: () => layout.relayout() };
	const { rectsFor } = layout;
	const { subscribe: onMoved } = moves;
	const { cue, onBarCue } = cues;
	const scroller = page ? null : viewport;
	const view = { api, decorations, overlays, input, rectsFor, ...steps, onMoved, cue, onBarCue };
	return {
		view: { ...view, pagesIn: page?.pagesIn ?? null, end: page?.end ?? end?.el ?? null, scroller },
		destroy() {
			input.stop();
			stopTabFocus();
			stopDecorating();
			decorations.dispose();
			overlays.dispose();
			readerApi.dispose();
			stopNavigate();
			stopWatching();
			detach();
			end?.destroy();
			layout.destroy();
		},
	};
}
