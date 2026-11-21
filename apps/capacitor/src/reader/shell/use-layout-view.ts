import { type RefObject, useEffect, useState } from "react";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { createDecorations, type Decorations } from "../decorations/decorations";
import { attachInput, type BookInput } from "../input/attach-input";
import type { WordSelection } from "../input/selection";
import { positionViewOf, type ReaderLayout } from "../layouts/layout";
import { createPageLayout } from "../layouts/page-layout";
import { createScrollLayout } from "../layouts/scroll-layout";
import { createOverlays, type Overlays } from "../overlays/overlays";
import { createReaderApi } from "./reader-api";
import type { ReaderSession } from "./reader-session";

export type LayoutView = {
	api: ReaderApi & { relayout(): void };
	decorations: Decorations;
	overlays: Overlays;
	input: BookInput;
	rectsFor: ReaderLayout["rectsFor"];
};

type Options = {
	paginationStyle: "scroll" | "page";
	pageTurnAnimation: boolean;
	margin: number;
	onTwoFingerTap: () => void;
	onSelection: (words: WordSelection | null) => void;
};

/**
 * Lays the session's book out in `hostRef`; rebuilt only when the mode
 * changes, and the controller re-shows its kept word in the new layout.
 */
export function useLayoutView(
	hostRef: RefObject<HTMLDivElement | null>,
	session: ReaderSession | null,
	{ paginationStyle, pageTurnAnimation, margin, onTwoFingerTap, onSelection }: Options,
) {
	const [view, setView] = useState<LayoutView | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the callbacks are state setters, stable for the mount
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
		host.querySelector<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
		const stopNavigate = layout.onUserNavigate(controller);
		const detach = controller.attach(positionViewOf(layout));
		const readerApi = createReaderApi(layout, controller, paginationStyle);
		const decorations = createDecorations();
		const stopDecorating = layout.onSectionsChange(decorations.sync);
		const overlays = createOverlays(renderer.root, layout);
		const input = attachInput(host, layout, {
			wordTap: page ? undefined : (word) => controller.navigate(word, "word-tap"),
			twoFingerTap: onTwoFingerTap,
			selection: onSelection,
			edgeTurn: page ? (direction) => page.turn(direction) : undefined,
		});
		const api = { ...readerApi, relayout: () => layout.relayout() };
		setView({ api, decorations, overlays, input, rectsFor: layout.rectsFor });
		return () => {
			setView(null);
			onSelection(null);
			input.stop();
			stopDecorating();
			decorations.dispose();
			overlays.dispose();
			readerApi.dispose();
			stopNavigate();
			detach();
			layout.destroy();
		};
	}, [session, paginationStyle, pageTurnAnimation, margin]);
	return view;
}
