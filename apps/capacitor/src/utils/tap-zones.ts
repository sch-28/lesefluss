import type { TapZonePreset } from "@lesefluss/core";
import { createContext, useContext } from "react";

/**
 * The turn a tap on a side third makes (1 on, -1 back), the middle third aside: by default the
 * side the book reads towards goes on, Swapped turns that round, Forward goes on from both.
 */
export function tapTurn(side: 1 | -1, rtl: boolean, preset: TapZonePreset = "default"): 1 | -1 {
	if (preset === "forward") return 1;
	const by = rtl ? -side : side;
	return (preset === "swapped" ? -by : by) as 1 | -1;
}

/** The reader's tap-zone preset, given once by the reader shell; outside it taps behave as by default. */
export const TapZones = createContext<TapZonePreset>("default");

export const useTapZones = () => useContext(TapZones);
