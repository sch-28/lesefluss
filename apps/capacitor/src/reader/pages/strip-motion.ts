/** The strip counts as still once it has not moved for this long. */
export const STILL_MS = 100;

/**
 * Which way the strip last moved (1 down, -1 up) and whether it still does, from
 * its scroll offset read at `now`; while it moves, `onStill` runs once it counts as still.
 */
export function createStripMotion(onStill: () => void) {
	let top: number | undefined;
	let movedAt = Number.NEGATIVE_INFINITY;
	let heading: 1 | -1 = 1;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const stop = () => clearTimeout(timer);
	const read = (scrollTop: number, now: number) => {
		if (top === undefined) top = scrollTop;
		if (scrollTop !== top) {
			heading = scrollTop > top ? 1 : -1;
			top = scrollTop;
			movedAt = now;
		}
		const stillIn = movedAt + STILL_MS - now;
		stop();
		if (stillIn > 0) timer = setTimeout(onStill, stillIn + 1);
		return { heading, isMoving: stillIn > 0 };
	};
	return { read, stop };
}
