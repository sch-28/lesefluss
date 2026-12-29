import { formatCount } from "@/utils/format-number";
import type { MarkShape } from "./mark-model";

/** What the reader calls a mark. */
export type MarkNoun = "drawing" | "note";

export const nounOf = (mark: Pick<MarkShape, "kind">): MarkNoun =>
	mark.kind === "text" ? "note" : "drawing";

const counted = (count: number, noun: MarkNoun) =>
	count === 0 ? [] : [`${formatCount(count)} ${noun}${count === 1 ? "" : "s"}`];

/** "2 drawings, 1 note", naming only what is there. */
export function countMarks(marks: readonly Pick<MarkShape, "kind">[]): string {
	const notes = marks.filter((mark) => mark.kind === "text").length;
	return [...counted(marks.length - notes, "drawing"), ...counted(notes, "note")].join(", ");
}
