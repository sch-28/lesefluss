import { createContext } from "react";

export type ReaderAmbience = {
	isMixerOpen: boolean;
	openMixer: () => void;
	/** The header shows its button, so the cue over the text is not needed. */
	hasHeaderButton: boolean;
	setHasHeaderButton: (has: boolean) => void;
};

/** Set by ReaderAmbience around every kind of book. */
export const AmbienceContext = createContext<ReaderAmbience | null>(null);
