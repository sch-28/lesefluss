import type { PaginationStyle } from "@lesefluss/core";
import type { VolumeKey } from "../../services/volume-keys";

type VolumeKeyAction = "next" | "prev" | "faster" | "slower";

/** Swapping only flips page direction; in RSVP volume up always means faster. */
export function volumeKeyAction(input: {
	key: VolumeKey;
	readerMode: "standard" | "rsvp";
	paginationStyle: PaginationStyle;
	invert: boolean;
}): VolumeKeyAction | null {
	if (input.readerMode === "rsvp") return input.key === "up" ? "faster" : "slower";
	if (input.paginationStyle !== "page") return null;
	const forward = input.key === "down" ? !input.invert : input.invert;
	return forward ? "next" : "prev";
}
