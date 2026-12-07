/** Resolves once the browser has had a chance to handle input and paint. */
export type YieldToBrowser = () => Promise<void>;

type WithScheduler = typeof globalThis & { scheduler?: { yield?: () => Promise<void> } };

/** `scheduler.yield()` where the engine has it (Chromium 129+), else an idle callback, else a task. */
export const yieldToBrowser: YieldToBrowser = () => {
	const scheduler = (globalThis as WithScheduler).scheduler;
	if (scheduler?.yield) return scheduler.yield();
	if (typeof requestIdleCallback === "function")
		return new Promise((resolve) => requestIdleCallback(() => resolve(), { timeout: 100 }));
	return new Promise((resolve) => setTimeout(resolve, 0));
};
