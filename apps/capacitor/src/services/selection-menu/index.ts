import { Capacitor, registerPlugin } from "@capacitor/core";
import { type RefObject, useEffect } from "react";

const SelectionMenuNative = registerPlugin<{
	setHidden(options: { hidden: boolean }): Promise<void>;
}>("SelectionMenu");

const hosts = new Set<RefObject<HTMLElement | null>>();
let hidden = false;

function setHidden(next: boolean) {
	if (next === hidden) return;
	hidden = next;
	if (Capacitor.getPlatform() !== "android") return;
	SelectionMenuNative.setHidden({ hidden: next }).catch(() => {});
}

/**
 * A long-press selects only after its hold, so the touch that starts it decides in time: on book
 * text the menu stays off, elsewhere (a sheet, a modal) it is back. A touch on the app's own
 * selection bar keeps the current selection and decides nothing.
 */
function onPointerDown(event: Event) {
	const target = event.target;
	if (!(target instanceof Element) || target.closest("[data-selection-bar]")) return;
	setHidden([...hosts].some((host) => host.current?.contains(target)));
}

/**
 * While mounted, Android's own Copy/Share menu stays off over a native selection of the book in
 * `hostRef`, as the classic reader has none there; a focused text field keeps it. Counted by
 * host, so a reader that remounts during a route transition never switches it back on under the
 * new one.
 */
export function useHiddenSystemSelectionMenu(hostRef: RefObject<HTMLElement | null>): void {
	useEffect(() => {
		if (hosts.size === 0) document.addEventListener("pointerdown", onPointerDown, true);
		hosts.add(hostRef);
		setHidden(true);
		return () => {
			hosts.delete(hostRef);
			if (hosts.size) return;
			document.removeEventListener("pointerdown", onPointerDown, true);
			setHidden(false);
		};
	}, [hostRef]);
}
