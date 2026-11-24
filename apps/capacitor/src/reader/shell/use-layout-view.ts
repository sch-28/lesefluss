import { type RefObject, useEffect, useState } from "react";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { createDecorations, type Decorations } from "../decorations/decorations";
import { attachInput, type BookInput } from "../input/attach-input";
import type { WordSelection } from "../input/selection";
import { positionViewOf, type ReaderLayout } from "../layouts/layout";
import { createPageLayout } from "../layouts/page-layout";
import { createScrollLayout } from "../layouts/scroll-layout";
import { createOverlays, type Overlays } from "../overlays/overlays";
import { type BarCues, barCues, barTap } from "./bar-cues";
import { createReaderApi } from "./reader-api";
import { watchReaderView } from "./reader-diagnostics";
import type { ReaderSession } from "./reader-session";
import { markTabFocus } from "./tab-focus";
import type { AnnotationTap } from "./use-annotation-taps";
import { withSpokenRuler } from "./use-reading-ruler";
import { scrollScreen, viewMoves } from "./view-moves";

export type LayoutView = {
	api: ReaderApi & { relayout(): void };
	decorations: Decorations;
	overlays: Overlays;
	input: BookInput;
	rectsFor: ReaderLayout["rectsFor"];
	/** A page in page mode, a screen in scroll mode: the volume keys' move. */
	step(direction: 1 | -1): void;
	/** The focus is on the book's view, whose own keys page or scroll it. */
	hasFocus(): boolean;
	onMoved(listener: () => void): () => void;
	onBarCue: BarCues["onBarCue"];
};

type Options = {
	paginationStyle: "scroll" | "page";
	pageTurnAnimation: boolean;
	margin: number;
	onTwoFingerTap: () => void;
	/** Scroll layout: a tap on a word. */
	onWordTap: (word: number) => void;
	onSelection: (words: WordSelection | null) => void;
	/** True when the tap on this word, glossary badge or comment marker opened something. */
	onAnnotationTap: (tap: AnnotationTap) => boolean;
};

/**
 * Lays the session's book out in `hostRef`; rebuilt only when the mode
 * changes, and the controller re-shows its kept word in the new layout.
 */
export function useLayoutView(
	hostRef: RefObject<HTMLDivElement | null>,
	session: ReaderSession | null,
	{ paginationStyle, pageTurnAnimation, margin, ...on }: Options,
) {
	const [view, setView] = useState<LayoutView | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the callbacks are state setters or ref forwarders, stable for the mount
	useEffect(() => {
		const host = hostRef.current;
		if (!host || !session) return;
		const { renderer, controller } = session;
		const page =
			paginationStyle === "page"
				? createPageLayout(renderer, { margin, animate: pageTurnAnimation })
				: null;
		const layout = page ?? createScrollLayout(renderer);
		layout.render(host);
		// Keys page the book only while its view has the focus.
		const viewport = host.querySelector<HTMLElement>("[tabindex]");
		viewport?.focus({ preventScroll: true });
		const stopTabFocus = viewport ? markTabFocus(viewport) : () => {};
		const cues = barCues();
		const moves = viewMoves(controller, () => cues.cue("hide"));
		const stopNavigate = layout.onUserNavigate(moves.sink);
		const detach = controller.attach(positionViewOf(layout));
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
			edgeTurn: page ? (direction) => page.turn(direction) : undefined,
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
		setView({ api, decorations, overlays, input, rectsFor, step, hasFocus, onMoved, onBarCue });
		return () => {
			setView(null);
			on.onSelection(null);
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
		};
	}, [session, paginationStyle, pageTurnAnimation, margin]);
	return view;
}
