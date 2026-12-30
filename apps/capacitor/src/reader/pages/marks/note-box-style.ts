import type { PageRotation } from "@lesefluss/core";
import type { CSSProperties } from "react";
import type { PageMarkWidth } from "@/services/db/schema";
import type { PageRect } from "../page-content";
import { turnedPoint } from "./mark-coords";
import { MARK_UNITS, NOTE_FONT_OF_PAGE, type NoteGeom } from "./mark-model";

/** A note's least height, in lines of its own text size: the editor's while it is empty. */
const MIN_NOTE_EM = 2.6;
/** A tap on the trimmed edge rounds to a place just past it. */
const EDGE = 0.002;

/**
 * A note's place and size on the shown page: its letters scale with the page, upright whatever its
 * turn. Where the page's margins are trimmed, a note that starts on the `part` shown stays inside it.
 */
export function noteBoxStyle(
	{ geom, width: size }: { geom: NoteGeom; width: PageMarkWidth },
	rotation: PageRotation,
	part: PageRect,
): CSSProperties {
	const at = turnedPoint(geom.x / MARK_UNITS, geom.y / MARK_UNITS, rotation);
	const unit = rotation === 90 || rotation === 270 ? "cqh" : "cqw";
	const width = `${(geom.w / MARK_UNITS) * 100}${unit}`;
	const right = part.x + part.width;
	const bottom = part.y + part.height;
	const isShown =
		at.x >= part.x - EDGE && at.x <= right + EDGE && at.y >= part.y - EDGE && at.y <= bottom + EDGE;
	if (!isShown || (part.width === 1 && part.height === 1))
		return {
			left: `min(${at.x * 100}%, calc(100% - ${width}))`,
			top: `${at.y * 100}%`,
			width,
			maxHeight: `${(1 - at.y) * 100}%`,
		};
	const least = `${NOTE_FONT_OF_PAGE[size] * MIN_NOTE_EM * 100}${unit}`;
	return {
		left: `max(${part.x * 100}%, min(${at.x * 100}%, calc(${right * 100}% - ${width})))`,
		top: `min(${at.y * 100}%, calc(${bottom * 100}% - ${least}))`,
		width,
		maxHeight: `max(${(bottom - at.y) * 100}%, ${least})`,
	};
}
