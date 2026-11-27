import { getOriginalStore } from "./original-store";
import { sweepOriginals } from "./service";

/** Each expired reservation is swept within this of its expiry. */
const SWEEP_INTERVAL_MS = 15 * 60 * 1000;

let sweeper: ReturnType<typeof setInterval> | null = null;

/** One loop per server process; a no-op without a store. */
export function startOriginalSweeper(): void {
	if (sweeper) return;
	const store = getOriginalStore();
	if (!store) return;
	let isSweeping = false;
	sweeper = setInterval(() => {
		if (isSweeping) return;
		isSweeping = true;
		sweepOriginals(store)
			.catch((error) => console.error("originals: sweep failed", error))
			.finally(() => {
				isSweeping = false;
			});
	}, SWEEP_INTERVAL_MS);
	sweeper.unref?.();
}
