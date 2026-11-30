/** On e-ink a screen step keeps this much of the last screen in view. */
export const EINK_OVERLAP = 0.1;

export const screenStep = (height: number, isEink: boolean) =>
	isEink ? height * (1 - EINK_OVERLAP) : Math.max(height * 0.875, height - 40);

/**
 * Screen steps over a scrolling viewport. A smooth step goes on from where the
 * last one is headed, as a smooth scroll from the current top would cut it short.
 */
export function createScreenSteps(viewport: HTMLElement, maxTop: () => number) {
	let target: number | null = null;
	viewport.addEventListener("scrollend", () => {
		target = null;
	});
	return {
		noteScroll() {
			if (target !== null && Math.abs(viewport.scrollTop - target) < 1) target = null;
		},
		/** Returns whether the viewport is there already. */
		step(by: number, isInstant: boolean): boolean {
			const from = isInstant ? viewport.scrollTop : (target ?? viewport.scrollTop);
			const top = Math.min(Math.max(from + by, 0), maxTop());
			target = isInstant || Math.abs(top - viewport.scrollTop) < 1 ? null : top;
			viewport.scrollTo({ top, behavior: isInstant ? "auto" : "smooth" });
			return isInstant;
		},
	};
}
