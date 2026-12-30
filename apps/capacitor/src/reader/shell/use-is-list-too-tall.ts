import { useLayoutEffect, useRef, useState } from "react";

/** Where RAIL_PART in page-drawing-controls.tsx draws its buttons closer together. */
const COMPACT_RAIL = "(max-height: 640px)";

/** Whether the list of tools does not fit the rail's room at this text size; it comes back once it does. */
export function useIsListTooTall(isListAllowed: boolean, hasTurns: boolean) {
	const rail = useRef<HTMLDivElement>(null);
	const [tooTall, setTooTall] = useState<{ needs: number; layout: string } | null>(null);
	useLayoutEffect(() => {
		const room = rail.current?.parentElement;
		const tools = rail.current?.firstElementChild;
		if (!room || !tools || !isListAllowed) return;
		const measure = () => {
			const { fontSize } = getComputedStyle(document.documentElement);
			const layout = [fontSize, matchMedia(COMPACT_RAIL).matches, hasTurns].join();
			if (tooTall) {
				if (room.clientHeight >= tooTall.needs || layout !== tooTall.layout) setTooTall(null);
				return;
			}
			const missing = tools.scrollHeight - tools.clientHeight;
			if (missing > 0) setTooTall({ needs: room.clientHeight + missing, layout });
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(room);
		observer.observe(tools);
		return () => observer.disconnect();
	}, [isListAllowed, hasTurns, tooTall]);
	return { rail, isListTooTall: tooTall !== null };
}
