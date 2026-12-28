import { type MouseEvent, type RefObject, useCallback, useRef } from "react";
import { tick } from "@/services/haptics";
import { dropHeldTap } from "./drop-held-tap";
import { surfaceAt } from "./marks/draw-surface";
import { noteAt } from "./marks/mark-place";
import { usePageDrawingContext } from "./marks/page-drawing";
import { useOpenPageMenu } from "./page-menu";
import type { PageSelectInput } from "./page-selection";
import type { PageText } from "./page-text";
import { type PageSelection, spanOf, wordAt } from "./page-text-layer";
import { isOnButton } from "./page-zones";
import type { Point } from "./page-zoom";
import { useWordPress } from "./use-word-press";

/**
 * The presses of the pages inside `host` on their words, and the menu a held finger or a right
 * click opens elsewhere on them. `isMenuOff` while another mode (drawing, a pin to place) has them.
 */
export function usePagePresses(
	host: RefObject<HTMLElement | null>,
	{ input, selection }: { input: PageSelectInput | null; selection: PageSelection | null },
	text: PageText | null,
	mode: { isDrawing: boolean; isMenuOff: boolean },
) {
	const openMenu = useOpenPageMenu();
	const drawing = usePageDrawingContext();
	const latest = useRef(drawing);
	latest.current = drawing;
	const openAt = useCallback(
		(at: Point) => {
			const surface = host.current && surfaceAt(host.current, at);
			if (!openMenu || !latest.current || !surface) return false;
			openMenu({ page: surface.page, at, note: noteAt(latest.current, surface, at) });
			return true;
		},
		[host, openMenu],
	);
	const hold = (at: Point) => {
		const surface = host.current && surfaceAt(host.current, at);
		if (text && surface && !text.words(surface.page)) return "unread";
		const isOpened = openAt(at);
		if (isOpened) {
			tick();
			dropHeldTap();
		}
		return isOpened;
	};
	const press = useWordPress(input, mode.isMenuOff ? null : hold);
	const isSelected = (at: Point) => {
		const hit = selection && text && wordAt(host.current, text, at);
		if (!hit || hit.page !== selection.page) return false;
		const { start, end } = spanOf(selection);
		return hit.word >= start && hit.word <= end;
	};
	/** The browser's own menu: a finger's hold is timed by the press, so only a mouse opens one here. */
	const onContextMenu = (event: MouseEvent<HTMLElement>) => {
		const { pointerType } = event.nativeEvent as Partial<globalThis.PointerEvent>;
		if (mode.isDrawing || pointerType === "touch" || press.isFingerDown())
			return event.preventDefault();
		if (mode.isMenuOff || isOnButton(event) || !event.currentTarget.contains(event.target as Node))
			return;
		const at = { x: event.clientX, y: event.clientY };
		if (isSelected(at) || !openAt(at)) return;
		event.preventDefault();
		press.leaveToMenu();
		input?.close();
	};
	return { press, onContextMenu };
}
