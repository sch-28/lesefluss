import { tapZone } from "../layouts/page-geometry";

/** What a tap or the user's own move means for the progress bar. */
export type BarCue = "show" | "toggle" | "hide";

export type BarCues = {
	cue(to: BarCue): void;
	/** Returns the stop. */
	onBarCue(listener: (cue: BarCue) => void): () => void;
};

export function barCues(): BarCues {
	const listeners = new Set<(cue: BarCue) => void>();
	return {
		cue(to) {
			for (const listener of listeners) listener(to);
		},
		onBarCue(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

/** As in the classic reader: in scroll any tap shows the bar, a word tap too; in page only the middle third toggles it. */
export const barTap = (cues: BarCues, view: HTMLElement | null, isPage: boolean) => (x: number) => {
	if (!isPage) cues.cue("show");
	else if (view && tapZone(view.getBoundingClientRect(), x) === 0) cues.cue("toggle");
};
