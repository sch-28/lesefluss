import type { PageTurnStyle, TapZonePreset } from "@lesefluss/core";
import { type RefObject, useEffect, useState } from "react";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { useHiddenSystemSelectionMenu } from "@/services/selection-menu";
import { useTapZones } from "@/utils/tap-zones";
import type { Decorations } from "../decorations/decorations";
import type { BookInput } from "../input/attach-input";
import type { ShownSelection, WordSelection } from "../input/selection";
import type { ReaderLayout } from "../layouts/layout";
import type { PageColumns } from "../layouts/page-geometry";
import type { PageLayout } from "../layouts/page-layout";
import type { Overlays } from "../overlays/overlays";
import type { BarCues } from "./bar-cues";
import { buildTextView } from "./layout-views/text";
import type { ReaderSession } from "./reader-session";
import type { AnnotationTap } from "./use-annotation-taps";

export type LayoutView = {
	api: ReaderApi & { relayout(): void };
	decorations: Decorations;
	overlays: Overlays;
	input: BookInput;
	rectsFor: ReaderLayout["rectsFor"];
	/** A page in page mode, a screen in scroll mode: the volume keys' move. */
	step(direction: 1 | -1): void;
	/** Page layout: the turn an arrow key names, towards a side of the screen (1 right). */
	stepTowards?(side: 1 | -1): void;
	/** The focus is on the book's view, whose own keys page or scroll it. */
	hasFocus(): boolean;
	onMoved(listener: () => void): () => void;
	cue: BarCues["cue"];
	onBarCue: BarCues["onBarCue"];
	/** The page layout's screens in a span of words; null in scroll. */
	pagesIn: PageLayout["pagesIn"] | null;
	/** What follows the book goes here: a block after its last line, or in pages the page after its last. */
	end: HTMLElement | null;
	/** The scroll layout's scrolling box, which auto-scroll moves; null in pages. */
	scroller: HTMLElement | null;
};

export type LayoutOptions = {
	paginationStyle: "scroll" | "page";
	pageTurnAnimation: boolean;
	pageTurnStyle: PageTurnStyle;
	tapZones?: TapZonePreset;
	margin: number;
	columns: Required<PageColumns>;
	onTwoFingerTap: () => void;
	/** Scroll layout: a tap on a word. */
	onWordTap: (word: number) => void;
	onSelection: (selection: ShownSelection | null) => void;
	/** The saved highlight's words on `word`, which a long press there selects. */
	highlightAt: (word: number) => WordSelection | null;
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
	options: LayoutOptions,
) {
	useHiddenSystemSelectionMenu(hostRef);
	const [view, setView] = useState<LayoutView | null>(null);
	const tapZones = useTapZones();
	const { paginationStyle, pageTurnAnimation, pageTurnStyle, margin } = options;
	// The scroll layout's one column follows Text width through typography, without a rebuild.
	const isPage = paginationStyle === "page";
	const pageColumns = isPage ? options.columns.columns : null;
	const pageTextWidth = isPage ? options.columns.textWidth : null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the callbacks are state setters or ref forwarders, stable for the mount
	useEffect(() => {
		const host = hostRef.current;
		if (!host || !session) return;
		const built = buildTextView(host, session, { ...options, tapZones });
		setView(built.view);
		return () => {
			setView(null);
			options.onSelection(null);
			built.destroy();
		};
	}, [
		session,
		paginationStyle,
		pageTurnAnimation,
		pageTurnStyle,
		margin,
		pageColumns,
		pageTextWidth,
		isPage ? tapZones : null,
	]);
	return view;
}
