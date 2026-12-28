import { type MouseEvent, type RefObject, useCallback, useEffect, useRef } from "react";
import { tick } from "@/services/haptics";
import { dropHeldTap } from "./drop-held-tap";
import { surfaceAt } from "./marks/draw-surface";
import { noteAt } from "./marks/mark-place";
import { usePageDrawingContext } from "./marks/page-drawing";
import { usePageMenu } from "./page-menu";
import type { PageSelectInput } from "./page-selection";
import type { PageText } from "./page-text";
import { type PageSelection, spanOf, wordAt } from "./page-text-layer";
import { isOnButton } from "./page-zones";
import type { Point } from "./page-zoom";
import { useInertPresses } from "./use-inert-presses";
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
	const menu = usePageMenu();
	const drawing = usePageDrawingContext();
	const latest = useRef(drawing);
	latest.current = drawing;
	const openAt = useCallback(
		(at: Point) => {
			const surface = host.current && surfaceAt(host.current, at);
			if (!menu || !latest.current || !surface) return false;
			const { page, rect } = surface;
			const onPage = { x: (at.x - rect.left) / rect.width, y: (at.y - rect.top) / rect.height };
			menu.open({ page, at, onPage, note: noteAt(latest.current, surface, at) });
			return true;
		},
		[host, menu],
	);
	/** A press outside the open menu that is beside the pages, or on something over them. */
	const isCovered = useRef(false);
	/** Its closing makes what lies under the finger live again, so the lift is dropped too. */
	const closeByHold = () => {
		if (menu?.isOpen()) {
			menu.close();
			dropHeldTap();
		}
		return false;
	};
	const hold = (at: Point) => {
		if (isCovered.current) return closeByHold();
		const surface = host.current && surfaceAt(host.current, at);
		if (text && surface && !text.words(surface.page)) return "unread";
		if (!openAt(at)) return closeByHold();
		tick();
		dropHeldTap();
		return true;
	};
	const words = input && {
		...input,
		begin: (at: Point) => !isCovered.current && input.begin(at),
	};
	const press = useWordPress(words, mode.isMenuOff ? null : hold);
	useInertPresses(host, press, () => menu?.isOpen() ?? false, isCovered);
	useEffect(() => {
		if (selection) menu?.close();
	}, [selection, menu]);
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
