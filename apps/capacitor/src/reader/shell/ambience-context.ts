import { createContext } from "react";

export type ReaderAmbience = {
	isMixerOpen: boolean;
	openMixer: () => void;
};

/** Set by ReaderAmbience around every kind of book. */
export const AmbienceContext = createContext<ReaderAmbience | null>(null);
