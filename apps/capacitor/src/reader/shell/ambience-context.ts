import { createContext } from "react";

export type ReaderAmbience = {
	isMixerOpen: boolean;
	openMixer: () => void;
	/** The header has room for its button, so no cue over the text; Draw only swaps the button out for a while. */
	hasHeaderButton: boolean;
	setHasHeaderButton: (has: boolean) => void;
};

/** Set by ReaderAmbience around every kind of book. */
export const AmbienceContext = createContext<ReaderAmbience | null>(null);
