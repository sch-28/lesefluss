import { createContext, type ReactNode, useContext, useRef } from "react";

const OverlayOpenContext = createContext(true);

/** Set by each overlay root, so its panel knows when it is animating out. */
export const OverlayOpenProvider = OverlayOpenContext.Provider;

/**
 * The value as it was while the overlay was last open. Callers clear what a dialog shows
 * (its target, its step) in the same render that closes it; the exit animation would then
 * play over shorter content, so the panel closed in two steps (LESE-404).
 */
export function useClosingValue<T>(value: T): T {
	const isOpen = useContext(OverlayOpenContext);
	const lastOpen = useRef(value);
	if (isOpen) lastOpen.current = value;
	return isOpen ? value : lastOpen.current;
}

/**
 * True while the overlay animates out. Its panel is inert then: the frozen content still
 * holds the old target's handlers, and a key press must not run them a second time.
 */
export function useIsOverlayClosing(): boolean {
	return !useContext(OverlayOpenContext);
}

export function ClosingContent({ children }: { children: ReactNode }) {
	return useClosingValue(children);
}
