import type { RefObject } from "react";
import { HereMark, type HereWord } from "./here-mark";
import { PageMarksLayer } from "./marks/page-marks-layer";
import { useDrawInput } from "./marks/use-draw-input";
import type { PageLinkTarget } from "./page-content";
import { linkLayerOf } from "./page-links";
import { type PinLayerInput, pinLayerOf } from "./page-pins";
import type { PageRenderer } from "./page-renderer";
import { dropAnyMenu, dropTouchMenu, usePageSelect } from "./page-selection";
import type { PageText } from "./page-text";
import { PageTextLayer } from "./page-text-layer";
import { useWordPress } from "./use-word-press";

type Point = { x: number; y: number };

/**
 * What a view lays over its window-mounted pages, bottom to top: the marks, the words (their selection,
 * the saved word's mark), the links, the comment pins. Pointer modes take turns: drawing takes every
 * press, a pin being placed stops selecting, and an open selection's press is no tap or turn.
 */
export function usePageLayers(
	host: RefObject<HTMLElement | null>,
	renderer: PageRenderer,
	input: {
		onLink?: (target: PageLinkTarget) => void;
		pins?: PinLayerInput | null;
		text?: PageText | null;
	},
) {
	const text = input.text ?? null;
	const links = linkLayerOf(renderer, input.onLink, host);
	const pins = pinLayerOf(input.pins, host);
	const draw = useDrawInput(host);
	const select = usePageSelect(text, host, !!input.pins?.onPlace || !!draw);
	const press = useWordPress(select.input);
	return {
		/** A tap the layers act on themselves (a pin placed or opened, a link); true when one did. */
		tapAt: pins ? (at: Point) => pins.tapAt(at) || (links?.tapAt(at) ?? false) : links?.tapAt,
		draw,
		hasControls: !!links || !!pins,
		over: (index: number, here?: HereWord | null) => (
			<>
				<PageMarksLayer index={index} size={renderer.size(index)} />
				{text && <PageTextLayer text={text} index={index} selection={select.selection} />}
				{text && here && <HereMark text={text} index={index} here={here} />}
				{links?.over(index)}
				{pins?.over(index)}
			</>
		),
		press,
		onContextMenu: draw ? dropAnyMenu : select.input ? dropTouchMenu : undefined,
		bar: select.bar,
	};
}
