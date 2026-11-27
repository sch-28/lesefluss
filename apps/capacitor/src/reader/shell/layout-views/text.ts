import { createDecorations } from "../../decorations/decorations";
import { attachInput } from "../../input/attach-input";
import { positionViewOf } from "../../layouts/layout";
import { createPageLayout } from "../../layouts/page-layout";
import { createScrollLayout } from "../../layouts/scroll-layout";
import { createOverlays } from "../../overlays/overlays";
import { barCues, barTap } from "../bar-cues";
import { stripInset } from "../browse-strip-inset";
import { createReaderApi } from "../reader-api";
import { watchReaderView } from "../reader-diagnostics";
import type { ReaderSession } from "../reader-session";
import { markTabFocus } from "../tab-focus";
import type { LayoutOptions, LayoutView } from "../use-layout-view";
import { withSpokenRuler } from "../use-reading-ruler";
import { scrollScreen, viewMoves } from "../view-moves";
import { quietMoves } from "./quiet-moves";

/** The text kind's view: the session's book laid out in `host`, and its teardown. */
export function buildTextView(
	host: HTMLElement,
	session: ReaderSession,
	{ paginationStyle, pageTurnAnimation, margin, ...on }: LayoutOptions,
): { view: LayoutView; destroy: () => void } {
	const { renderer, controller } = session;
	const page =
		paginationStyle === "page"
			? createPageLayout(renderer, { margin, animate: pageTurnAnimation })
			: null;
	const layout = page ?? createScrollLayout(renderer, { jumpInsetPx: stripInset(controller) });
	layout.render(host);
	// Keys page the book only while its view has the focus.
	const viewport = host.querySelector<HTMLElement>("[tabindex]");
	viewport?.focus({ preventScroll: true });
	const stopTabFocus = viewport ? markTabFocus(viewport) : () => {};
	const cues = barCues();
	const moves = viewMoves(controller, () => cues.cue("hide"));
	const stopNavigate = layout.onUserNavigate(moves.sink);
	const quiet = quietMoves(moves);
	const detach = controller.attach(quiet.ofView(positionViewOf(layout)));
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
		swipe: page ? (direction) => void page.turn(direction) : undefined,
		tap: barTap(cues, viewport, !!page),
	});
	const api = { ...readerApi, relayout: () => layout.relayout() };
	const step = (to: 1 | -1) =>
		page ? page.turn(to) : viewport && scrollScreen(viewport, moves.sink, to);
	const hasFocus = () => !!viewport?.contains(viewport.ownerDocument.activeElement);
	const { rectsFor } = layout;
	const { subscribe: onMoved } = moves;
	const { onBarCue } = cues;
	return {
		view: { api, decorations, overlays, input, rectsFor, step, hasFocus, onMoved, onBarCue },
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
			layout.destroy();
		},
	};
}
