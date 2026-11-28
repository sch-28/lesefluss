import { useEffect, useRef } from "react";

/**
 * After an action whose button leaves the page, puts focus on the first enabled
 * button left in `box`, so keyboard and screen reader users are not dropped to
 * the top of the page. Focus the user moved elsewhere is left alone.
 */
export function useKeepFocus<T extends HTMLElement>(view: unknown) {
	const box = useRef<T | null>(null);
	const armed = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs once for each view the caller names.
	useEffect(() => {
		if (!armed.current) return;
		const active = document.activeElement;
		if (active && active !== document.body && active.isConnected) {
			if (!box.current?.contains(active)) armed.current = false;
			return;
		}
		// A busy view disables every button; stay armed until one is enabled again.
		const target = box.current?.querySelector<HTMLElement>("button:not(:disabled)");
		if (!target) return;
		armed.current = false;
		target.focus();
	}, [view]);
	return {
		box,
		arm: () => {
			armed.current = true;
		},
	};
}
