import type { RefObject } from "react";
import { CropBox, wholeSize } from "./crop-box";
import { HereMark, type HereWord } from "./here-mark";
import { PageMarksLayer } from "./marks/page-marks-layer";
import { useDrawInput } from "./marks/use-draw-input";
import type { PageLinkTarget } from "./page-content";
import { linkLayerOf } from "./page-links";
import { PageMenuMark } from "./page-menu";
import { type PinLayerInput, pinLayerOf } from "./page-pins";
import { anyTapOf } from "./page-presses";
import type { PageRenderer } from "./page-renderer";
import { usePageSelect } from "./page-selection";
import type { PageText } from "./page-text";
import { PageTextLayer } from "./page-text-layer";
import { usePagePresses } from "./use-page-presses";

/**
 * What a view lays over its window-mounted pages, bottom to top: highlights and search hits, marks,
 * words (their selection, the saved word's mark), links, comment pins, the open menu's spot.
 * Pointer modes take turns: drawing takes every press, a pin being placed stops selecting, an open
 * selection's is no tap or turn.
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
	const isBusy = !!input.pins?.onPlace || !!draw;
	const select = usePageSelect(text, host, isBusy);
	const presses = usePagePresses(host, select, text, { isDrawing: !!draw, isMenuOff: isBusy });
	return {
		/** A tap the layers act on themselves (a pin placed or opened, a link, a highlight); true when one did. */
		tapAt: anyTapOf(pins?.tapAt, links?.tapAt, select.highlights?.tapAt),
		draw,
		hasControls: !!links || !!pins,
		over: (index: number, here?: HereWord | null) => (
			<CropBox crop={renderer.cropOf?.(index) ?? null}>
				{select.highlights?.over(index)}
				<PageMarksLayer index={index} size={wholeSize(renderer, index)} />
				{text && <PageTextLayer text={text} index={index} selection={select.selection} />}
				{text && here && <HereMark text={text} index={index} here={here} />}
				{links?.over(index)}
				{pins?.over(index)}
				<PageMenuMark index={index} />
			</CropBox>
		),
		...presses,
		bar: select.bar,
	};
}
