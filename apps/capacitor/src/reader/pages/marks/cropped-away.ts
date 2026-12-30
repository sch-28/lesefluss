import type { PageRotation } from "@lesefluss/core";
import type { PageRect } from "../page-content";
import type { MarkShape } from "./mark-model";
import { shownBounds } from "./mark-shapes";

/** How far past the trimmed edge a shape may poke, in fractions of the page, and still count as shown. */
const POKE = 0.02;
const NOTE_POKE = 0.002;

/** Whether trimming a page to `crop` cuts off part of `shape`, or the corner its note starts at. */
export function isCroppedAway(shape: MarkShape, rotation: PageRotation, crop: PageRect): boolean {
	const { left, top, right, bottom } = shownBounds(shape, rotation);
	const endX = crop.x + crop.width;
	const endY = crop.y + crop.height;
	const isNote = shape.kind === "text";
	const isOutside = left >= endX || top >= endY || right <= crop.x || bottom <= crop.y;
	if (!isNote && isOutside) return true;
	const poke = isNote ? NOTE_POKE : POKE;
	return left < crop.x - poke || top < crop.y - poke || right > endX + poke || bottom > endY + poke;
}
