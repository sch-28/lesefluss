import { useCallback, useLayoutEffect, useRef } from "react";

/** One function for the component's life that calls the latest `callback`, so a memoized child does not re-render for it. */
export function useStableCallback<A extends unknown[], R>(
	callback: (...args: A) => R,
): (...args: A) => R {
	const latest = useRef(callback);
	useLayoutEffect(() => {
		latest.current = callback;
	});
	return useCallback((...args: A) => latest.current(...args), []);
}
