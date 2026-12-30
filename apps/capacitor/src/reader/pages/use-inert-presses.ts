import { type RefObject, useEffect, useRef } from "react";
import type { Point } from "./page-zoom";
import type { WordPress } from "./word-press";

/** What a press at `at` would land on if no open menu held the page inert. */
function under(at: Point): Element | null {
	const { style } = document.body;
	const inert = style.pointerEvents;
	style.pointerEvents = "";
	const element = document.elementFromPoint(at.x, at.y);
	style.pointerEvents = inert;
	return element;
}

/**
 * Hands a finger's presses beside the open menu to the pages' own press. The menu takes the
 * pointer events from the whole body, so they land on the root element and no page sees them;
 * Radix closes the menu on the click after a tap, and a hold has none. A mouse closes it as it
 * goes down, and its right click then reaches the page.
 */
export function useInertPresses(
	host: RefObject<HTMLElement | null>,
	press: WordPress,
	isMenuOpen: () => boolean,
	/** Set for each such press: whether it is beside the pages or on something over them. */
	isCovered: RefObject<boolean>,
) {
	const isMenuOpenRef = useRef(isMenuOpen);
	isMenuOpenRef.current = isMenuOpen;
	useEffect(() => {
		let id: number | null = null;
		const pointOf = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY });
		const end = () => {
			id = null;
			isCovered.current = false;
		};
		const down = (event: PointerEvent) => {
			if (!event.isPrimary) {
				if (id !== null) press.cancel();
				return;
			}
			end();
			if (event.pointerType === "mouse" || event.target !== document.documentElement) return;
			if (!isMenuOpenRef.current()) return;
			id = event.pointerId;
			const at = pointOf(event);
			const element = under(at);
			isCovered.current =
				!host.current?.contains(element) || !!element?.closest("button, textarea");
			press.down(at, event.pointerType);
		};
		const listening = new AbortController();
		const options = { capture: true, signal: listening.signal };
		const listen = (type: "pointermove" | "pointerup" | "pointercancel", act: typeof down) =>
			window.addEventListener(type, (event) => event.pointerId === id && act(event), options);
		window.addEventListener("pointerdown", down, options);
		listen("pointermove", (event) => press.move(pointOf(event)));
		listen("pointerup", (event) => {
			press.up(pointOf(event), event.timeStamp);
			end();
		});
		listen("pointercancel", () => {
			press.cancel();
			end();
		});
		return () => listening.abort();
	}, [host, press, isCovered]);
}
