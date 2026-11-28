/** The follow toast as the reader sees it: sonner closes a toast when its action is clicked. */
type Shown = { label: string; onClick: () => void; until: number };

export const shownToast = { current: null as Shown | null, now: () => 0 };

export const toast = {
	info(_message: string, options: { duration: number; action: Omit<Shown, "until"> }) {
		shownToast.current = { ...options.action, until: shownToast.now() + options.duration };
	},
	dismiss() {
		shownToast.current = null;
	},
};
